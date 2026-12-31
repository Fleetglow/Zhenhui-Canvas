"""Read-only Skills maintained by the local administrator, not a sandbox."""
from contextlib import ExitStack
import errno
import hashlib
import logging
import math
import os
import re
import shutil
import stat
import time
from pathlib import Path

from fastapi import HTTPException
import yaml

from utils.file_utils import is_safe_basename

logger = logging.getLogger(__name__)
MAX_SKILLS = 64


def valid_skill_id(value):
    return is_safe_basename(value)


class SkillError(HTTPException):
    def __init__(self, code, message, status_code=400):
        super().__init__(status_code=status_code, detail=message)
        self.code = code


def _fail(code='skill_invalid', message='Skill 格式或文件不安全', status_code=400):
    raise SkillError(code, message, status_code)


def _identity(info):
    # Windows lstat may expose creation time as ctime while fstat exposes change time.
    # Compare stable identity plus size/mtime; retain ctime on POSIX where it agrees.
    result = (info.st_dev, info.st_ino, info.st_mode, info.st_size, info.st_mtime_ns)
    return result if os.name == 'nt' else (*result, info.st_ctime_ns)


def _checked(path, directory=False):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
        _fail('skill_link', 'Skill 不允许符号链接或重解析点')
    if not (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)):
        _fail()
    return info


def _single_line(value):
    return (isinstance(value, str) and bool(value.strip())
            and not any(ord(char) < 32 or ord(char) == 127 or char in '\u0085\u2028\u2029' for char in value))


class _SkillLoader(yaml.SafeLoader):
    def construct_mapping(self, node, deep=False):
        # Keep SafeLoader's YAML semantics, but reject explicit duplicate keys.
        if not isinstance(node, yaml.MappingNode):
            return super().construct_mapping(node, deep=deep)
        seen = set()
        for key_node, _ in node.value:
            if key_node.tag == 'tag:yaml.org,2002:merge':
                continue
            key = self.construct_object(key_node, deep=deep)
            try:
                if key in seen:
                    raise yaml.constructor.ConstructorError(None, None, 'duplicate key', key_node.start_mark)
                seen.add(key)
            except TypeError:
                raise yaml.constructor.ConstructorError(None, None, 'invalid mapping key', key_node.start_mark) from None
        return super().construct_mapping(node, deep=deep)


def _parse(raw):
    def invalid(reason, line=1, column=1):
        _fail(message=f'Skill {reason}（行 {line}，列 {column}）')

    try:
        text = raw.decode('utf-8-sig')
    except UnicodeError:
        invalid('文件必须为 UTF-8 文本')
    if '\x00' in text:
        invalid('文件含不允许的空字符')
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].rstrip('\r\n') != '---':
        invalid('缺少 frontmatter 起始分隔符 ---')
    end = next((index for index in range(1, len(lines)) if lines[index].rstrip('\r\n') == '---'), None)
    if end is None:
        invalid('缺少 frontmatter 结束分隔符 ---', len(lines), 1)
    loader = None
    try:
        loader = _SkillLoader(''.join(lines[1:end]))
        node = loader.get_single_node()
        if not isinstance(node, yaml.MappingNode):
            invalid('frontmatter 必须为 YAML 映射', 2, 1)
        values = loader.construct_document(node)
        marks = {key.value: value.start_mark for key, value in node.value
                 if key.tag == 'tag:yaml.org,2002:str' and key.value in {'name', 'description'}}
    except (yaml.YAMLError, ValueError, RecursionError) as error:
        # Never echo PyYAML's diagnostic: it can include source, paths or secrets.
        if getattr(error, 'problem', None) == 'duplicate key':
            reason = 'YAML 重复键'
        elif isinstance(error, yaml.scanner.ScannerError):
            reason = 'YAML 词法错误，请检查引号、转义或缩进'
        elif isinstance(error, yaml.parser.ParserError):
            reason = 'YAML 结构错误，请检查括号、列表或缩进'
        elif isinstance(error, yaml.reader.ReaderError):
            reason = 'YAML 含不允许的字符'
        elif isinstance(error, RecursionError):
            reason = 'YAML 嵌套或别名递归过深'
        else:
            reason = 'YAML 标签、映射键或标量类型无效'
        mark = getattr(error, 'problem_mark', None)
        invalid(reason, mark.line + 2 if mark else 2, mark.column + 1 if mark else 1)
    finally:
        if loader is not None:
            loader.dispose()
    for field in ('name', 'description'):
        value = values.get(field)
        mark = marks.get(field)
        line, column = (mark.line + 2, mark.column + 1) if mark else (2, 1)
        if not isinstance(value, str) or not value.strip():
            invalid(f'{field} 必须为非空字符串', line, column)
        if field == 'description':
            value = ' '.join(value.split())
        if not _single_line(value) or not _valid_text(value):
            invalid(f'{field} 必须为有效单行文本', line, column)
        values[field] = value
    body = ''.join(lines[end + 1:])
    if not body.strip():
        invalid('正文不能为空', end + 2, 1)
    return values['name'], values['description'], body


def _valid_time(value):
    try:
        return type(value) in (int, float) and math.isfinite(value) and value > 0
    except OverflowError:
        return False


def _text_version(text):
    return 'sha256:' + hashlib.sha256(text.encode('utf-8')).hexdigest()


def _valid_text(text):
    if not isinstance(text, str) or '\x00' in text:
        return False
    try:
        text.encode('utf-8')
        return True
    except UnicodeError:
        return False


def _valid_path(path):
    if not _valid_text(path) or not path or '\\' in path or ':' in path:
        return False
    for part in path.split('/'):
        if (not part or part in {'.', '..'} or part.endswith(('.', ' '))
                or any(ord(char) < 32 or 127 <= ord(char) <= 159 for char in part)
                or any(char in '<>"|?*' for char in part)
                or re.fullmatch(r'(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])',
                                part.split('.')[0].rstrip(' '), re.I)):
            return False
    return True


def validate_skill_read_args(args) -> tuple[str, int, int]:
    """Validate one page request. Neither text length nor offset has a hard cap."""
    if not isinstance(args, dict) or set(args) - {'path', 'offset', 'limit'}:
        _fail('invalid_arguments', 'Skill 读取参数无效')
    path, offset, limit = args.get('path'), args.get('offset', 0), args.get('limit', 4000)
    if not _valid_path(path):
        _fail('skill_path_denied', 'Skill 资料路径不允许')
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 16000:
        _fail('invalid_arguments', 'Skill 分页参数无效')
    return path, offset, limit


def validate_skill_snapshot(snapshot, skill_id):
    """Validate stored shape without disk reads, size caps or legacy upgrades."""
    def invalid():
        _fail('skill_snapshot_invalid', 'Skill 冻结资料缺失或损坏，请新建任务')

    keys = {'schemaVersion', 'skillId', 'name', 'description', 'version', 'body', 'loadedAt'}
    if not isinstance(snapshot, dict):
        invalid()
    schema = snapshot.get('schemaVersion')
    if (type(schema) is not int or schema not in (1, 2)
            or set(snapshot) != (keys if schema == 1 else keys | {'sourceIdentity', 'files'})
            or not valid_skill_id(skill_id) or snapshot.get('skillId') != skill_id
            or not _single_line(snapshot.get('name')) or not _single_line(snapshot.get('description'))
            or not _valid_text(snapshot.get('name')) or not _valid_text(snapshot.get('description'))
            or not isinstance(snapshot.get('version'), str) or not re.fullmatch(r'sha256:[0-9a-f]{64}', snapshot['version'])
            or not _valid_text(snapshot.get('body')) or not snapshot['body'].strip()
            or not _valid_time(snapshot.get('loadedAt'))):
        invalid()
    if schema == 1:
        return snapshot
    source = snapshot['sourceIdentity']
    if not isinstance(source, dict) or set(source) != {'root', 'directory'}:
        invalid()
    for identity in source.values():
        if not isinstance(identity, list) or len(identity) != 2 or any(type(item) is not int for item in identity):
            invalid()
    files = snapshot['files']
    if not isinstance(files, dict) or 'SKILL.md' not in files:
        invalid()
    for path, record in files.items():
        if (not _valid_path(path) or not isinstance(record, dict) or set(record) != {'text', 'version', 'loadedAt'}
                or not _valid_text(record.get('text')) or not _valid_time(record.get('loadedAt'))
                or record.get('version') != _text_version(record['text'])):
            invalid()
    primary = files['SKILL.md']
    try:
        name, description, body = _parse(primary['text'].encode('utf-8'))
    except SkillError:
        invalid()
    if ((name, description, body) != (snapshot['name'], snapshot['description'], snapshot['body'])
            or primary['version'] != snapshot['version'] or primary['loadedAt'] != snapshot['loadedAt']):
        invalid()
    return snapshot


def _stable_identity(info):
    return [info.st_dev, info.st_ino]


def _decode_file(raw):
    try:
        text = raw.decode('utf-8-sig')
    except UnicodeError:
        _fail('skill_file_not_text', 'Skill 资料必须为 UTF-8 文本')
    if '\x00' in text:
        _fail('skill_file_not_text', 'Skill 资料必须为 UTF-8 文本')
    return text


def _posix_read(root, skill_id, path, expected):
    """Hold every ancestor FD; never follow a link, even in the configured root."""
    with ExitStack() as stack:
        flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK
        def directory(name, parent=None):
            before = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if not stat.S_ISDIR(before.st_mode):
                _fail('skill_path_denied', 'Skill 资料路径不允许')
            fd = os.open(name, flags, dir_fd=parent)
            stack.callback(os.close, fd)
            if _stable_identity(before) != _stable_identity(os.fstat(fd)):
                _fail('skill_source_changed', 'Skill 来源目录已变化，请新建任务')
            held.append((parent, name, fd))
            return fd

        held = []
        absolute = Path(os.path.abspath(root))
        try:
            parent = directory(absolute.anchor)
            for part in absolute.parts[1:]:
                parent = directory(part, parent)
            root_fd = parent
            skill_fd = directory(skill_id, root_fd)
        except (OSError, SkillError):
            if expected is not None:
                _fail('skill_source_changed', 'Skill 来源目录已变化，请新建任务')
            raise
        source = {'root': _stable_identity(os.fstat(root_fd)), 'directory': _stable_identity(os.fstat(skill_fd))}
        if expected is not None and source != expected:
            _fail('skill_source_changed', 'Skill 来源目录已变化，请新建任务')
        parent = skill_fd
        for part in path.split('/')[:-1]:
            parent = directory(part, parent)
        name = path.split('/')[-1]
        before = os.stat(name, dir_fd=parent, follow_symlinks=False)
        if not stat.S_ISREG(before.st_mode):
            _fail('skill_path_denied', 'Skill 资料路径不允许')
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        with os.fdopen(fd, 'rb') as stream:
            opened = os.fstat(stream.fileno())
            if _identity(before) != _identity(opened) or not stat.S_ISREG(opened.st_mode):
                _fail('skill_file_changed', 'Skill 资料读取期间发生变化')
            raw = stream.read()
            try:
                unchanged = (_identity(opened) == _identity(os.fstat(stream.fileno()))
                             and _identity(opened) == _identity(os.stat(name, dir_fd=parent, follow_symlinks=False)))
            except OSError:
                unchanged = False
            if not unchanged:
                _fail('skill_file_changed', 'Skill 资料读取期间发生变化')
        for ancestor, name, fd in held:
            try:
                current = os.stat(name, dir_fd=ancestor, follow_symlinks=False)
                unchanged = stat.S_ISDIR(current.st_mode) and _stable_identity(current) == _stable_identity(os.fstat(fd))
            except OSError:
                unchanged = False
            if not unchanged:
                _fail('skill_source_changed', 'Skill 来源目录已变化，请新建任务')
        return _decode_file(raw), source


def _windows_read(root, skill_id, path, expected):
    """Pin ancestor handles without FILE_SHARE_DELETE before opening any child.

    OPEN_REPARSE_POINT prevents traversal at each component. Ordinary users cannot
    replace pinned directories; local administrators remain outside this boundary.
    """
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    class FileInfo(ctypes.Structure):
        _fields_ = [('attributes', wintypes.DWORD), ('creation', wintypes.FILETIME),
                    ('access', wintypes.FILETIME), ('write', wintypes.FILETIME),
                    ('volume', wintypes.DWORD), ('sizeHigh', wintypes.DWORD),
                    ('sizeLow', wintypes.DWORD), ('links', wintypes.DWORD),
                    ('indexHigh', wintypes.DWORD), ('indexLow', wintypes.DWORD)]

    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    info_fn = kernel.GetFileInformationByHandle
    info_fn.argtypes = [wintypes.HANDLE, ctypes.POINTER(FileInfo)]
    info_fn.restype = wintypes.BOOL
    close = kernel.CloseHandle
    close.argtypes = [wintypes.HANDLE]
    close.restype = wintypes.BOOL
    read = kernel.ReadFile
    read.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
    read.restype = wintypes.BOOL
    file_type = kernel.GetFileType
    file_type.argtypes = [wintypes.HANDLE]
    file_type.restype = wintypes.DWORD
    final_name = kernel.GetFinalPathNameByHandleW
    final_name.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    final_name.restype = wintypes.DWORD

    def info(handle):
        row = FileInfo()
        if not info_fn(handle, ctypes.byref(row)):
            raise ctypes.WinError(ctypes.get_last_error())
        identity = [row.volume, (row.indexHigh << 32) | row.indexLow]
        fingerprint = (identity, row.attributes, row.sizeHigh, row.sizeLow, row.write.dwHighDateTime, row.write.dwLowDateTime)
        return row, identity, fingerprint

    with ExitStack() as stack:
        def open_handle(location, directory):
            # Directories allow concurrent content changes, but never deletion/rename.
            handle = create(str(location), 0x80 if directory else 0x80000000,
                            3 if directory else 1, None, 3, 0x00200000 | 0x02000000, None)
            if handle == wintypes.HANDLE(-1).value:
                raise ctypes.WinError(ctypes.get_last_error())
            stack.callback(close, handle)
            row, identity, fingerprint = info(handle)
            if row.attributes & 0x400 or bool(row.attributes & 0x10) != directory or file_type(handle) != 1:
                _fail('skill_path_denied', 'Skill 资料路径不允许')
            size = final_name(handle, None, 0, 0)
            if not size:
                raise ctypes.WinError(ctypes.get_last_error())
            buffer = ctypes.create_unicode_buffer(size + 1)
            count = final_name(handle, buffer, len(buffer), 0)
            if not count or count >= len(buffer):
                _fail('skill_path_denied', 'Skill 资料路径不允许')
            actual = buffer.value
            if actual.startswith('\\\\?\\UNC\\'):
                actual = '\\\\' + actual[8:]
            elif actual.startswith('\\\\?\\'):
                actual = actual[4:]
            if os.path.normcase(os.path.normpath(actual)) != os.path.normcase(os.path.normpath(str(location))):
                _fail('skill_path_denied', 'Skill 资料路径不允许')
            return handle, identity, fingerprint

        absolute = Path(os.path.abspath(root))
        # UNC roots have remotely controlled server semantics; fail closed.
        if str(absolute).startswith('\\\\'):
            _fail('skill_path_denied', 'Skill 资料路径不允许')
        current = Path(absolute.anchor)
        try:
            root_handle, root_identity, _ = open_handle(current, True)
            for part in absolute.parts[1:]:
                current /= part
                root_handle, root_identity, _ = open_handle(current, True)
            current /= skill_id
            directory_handle, directory_identity, _ = open_handle(current, True)
        except (OSError, SkillError):
            if expected is not None:
                _fail('skill_source_changed', 'Skill 来源目录已变化，请新建任务')
            raise
        source = {'root': root_identity, 'directory': directory_identity}
        if expected is not None and source != expected:
            _fail('skill_source_changed', 'Skill 来源目录已变化，请新建任务')
        for part in path.split('/')[:-1]:
            current /= part
            open_handle(current, True)
        current /= path.split('/')[-1]
        handle, _, before = open_handle(current, False)
        chunks = []
        buffer = ctypes.create_string_buffer(65536)
        while True:
            count = wintypes.DWORD()
            if not read(handle, buffer, len(buffer), ctypes.byref(count), None):
                raise ctypes.WinError(ctypes.get_last_error())
            if not count.value:
                break
            chunks.append(buffer.raw[:count.value])
        if before != info(handle)[2]:
            _fail('skill_file_changed', 'Skill 资料读取期间发生变化')
        if info(root_handle)[1] != source['root'] or info(directory_handle)[1] != source['directory']:
            _fail('skill_source_changed', 'Skill 来源目录已变化，请新建任务')
        return _decode_file(b''.join(chunks)), source


class AgentSkills:
    def __init__(self, config):
        self.config = config

    @property
    def root(self) -> Path:
        skills_dir = getattr(self.config, 'skills_dir', None)
        return Path(skills_dir) if skills_dir is not None else Path(self.config.data_dir) / 'skills'

    def migrate_legacy_skills(self) -> int:
        """Copy legacy skills from app_config_dir/skills into data_dir/skills without overwriting."""
        legacy_root = Path(self.config.app_config_dir) / 'skills'
        target_root = self.root
        try:
            if legacy_root.resolve() == target_root.resolve():
                return 0
            _checked(legacy_root, directory=True)
            if target_root.exists() or target_root.is_symlink():
                _checked(target_root, directory=True)
        except (FileNotFoundError, OSError, SkillError):
            return 0
        copied = 0
        try:
            entries = sorted(os.scandir(legacy_root), key=lambda entry: entry.name)
        except OSError:
            return 0
        for entry in entries:
            if not valid_skill_id(entry.name):
                continue
            source = Path(entry.path)
            destination = target_root / entry.name
            if destination.exists():
                continue
            try:
                _checked(source, directory=True)
                target_root.mkdir(parents=True, exist_ok=True)
                self._copy_skill_tree(source, destination)
                copied += 1
            except (OSError, SkillError):
                logger.warning('跳过无法迁移的旧 Skill 目录：%s', entry.name, exc_info=True)
                shutil.rmtree(destination, ignore_errors=True)
        if copied:
            logger.info('已从旧配置目录迁移 %d 个 Skill 到数据目录：%s', copied, target_root)
        return copied

    @staticmethod
    def _copy_skill_tree(source: Path, destination: Path) -> None:
        destination.mkdir(parents=True, exist_ok=True)
        for current_root, dirs, files in os.walk(source, followlinks=False):
            current = Path(current_root)
            rel_dir = current.relative_to(source)
            safe_dirs = []
            for dirname in dirs:
                child = current / dirname
                try:
                    _checked(child, directory=True)
                except (OSError, SkillError):
                    continue
                if not _valid_path((rel_dir / dirname).as_posix()):
                    continue
                (destination / rel_dir / dirname).mkdir(parents=True, exist_ok=True)
                safe_dirs.append(dirname)
            dirs[:] = safe_dirs
            for filename in files:
                child = current / filename
                try:
                    _checked(child, directory=False)
                except (OSError, SkillError):
                    continue
                if not _valid_path((rel_dir / filename).as_posix()):
                    continue
                shutil.copy2(child, destination / rel_dir / filename)

    def list_skills(self):
        try:
            try:
                before = _checked(self.root, directory=True)
            except FileNotFoundError:
                return {'skills': [], 'warnings': [{'code': 'skills_missing', 'message': '尚未配置本地 Skills 目录'}]}
            names = []
            with os.scandir(self.root) as entries:
                for entry in entries:
                    names.append(entry.name)
                    if len(names) > MAX_SKILLS:
                        _fail('skills_limit', 'Skills 目录条目超过 64 项上限', 503)
            if _identity(before) != _identity(_checked(self.root, directory=True)):
                _fail('skills_changed', 'Skills 目录读取期间发生变化', 503)
            skills, warnings = [], []
            for name in sorted(names):
                try:
                    snapshot = self.load_snapshot(name)
                    skills.append({'id': snapshot['skillId'], 'name': snapshot['name'], 'description': snapshot['description']})
                except SkillError as error:
                    entry_name = name.encode('utf-8', errors='backslashreplace').decode('utf-8')
                    warning = {'code': error.code, 'message': error.detail, 'entryName': entry_name}
                    if valid_skill_id(name):
                        warning['skillId'] = name
                    warnings.append(warning)
            return {'skills': skills, **({'warnings': warnings} if warnings else {})}
        except SkillError as error:
            raise SkillError(error.code, error.detail, 503) from None
        except OSError:
            raise SkillError('skills_unavailable', 'Skills 目录不可读取', 503) from None

    def load_snapshot(self, skill_id):
        if not valid_skill_id(skill_id):
            _fail('skill_id_invalid', 'Skill ID 无效')
        text, source = self._read_source(skill_id, 'SKILL.md')
        name, description, body = _parse(text.encode('utf-8'))
        record = {'text': text, 'version': _text_version(text), 'loadedAt': time.time()}
        return {'schemaVersion': 2, 'skillId': skill_id, 'name': name, 'description': description,
                'version': record['version'], 'body': body, 'loadedAt': record['loadedAt'],
                'sourceIdentity': source, 'files': {'SKILL.md': record}}

    def _read_source(self, skill_id, path, expected=None):
        try:
            reader = _windows_read if os.name == 'nt' else _posix_read
            return reader(self.root, skill_id, path, expected)
        except OSError as error:
            if error.errno in (errno.ELOOP, errno.ENOTDIR):
                raise SkillError('skill_path_denied', 'Skill 资料路径不允许') from None
            if isinstance(error, FileNotFoundError):
                raise SkillError('skill_file_not_found', 'Skill 资料不存在') from None
            raise SkillError('skill_unavailable', 'Skill 资料不可读取') from None

    def prepare_file_read(self, snapshot, path: str):
        """Freeze a first read; caller must persist candidate before returning a page."""
        if (not isinstance(snapshot, dict) or not snapshot
                or (type(snapshot.get('schemaVersion')) is int and snapshot['schemaVersion'] == 1)):
            _fail('skill_read_unavailable', 'Skill 资料读取不可用，请新建任务')
        validate_skill_snapshot(snapshot, snapshot.get('skillId'))
        path, _, _ = validate_skill_read_args({'path': path})
        if path in snapshot['files']:
            return snapshot, snapshot['files'][path]
        text, _ = self._read_source(snapshot['skillId'], path, snapshot['sourceIdentity'])
        record = {'text': text, 'version': _text_version(text), 'loadedAt': time.time()}
        candidate = {**snapshot, 'files': {**snapshot['files'], path: record}}
        return candidate, record
