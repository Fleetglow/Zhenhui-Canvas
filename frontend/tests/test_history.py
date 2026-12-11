import json
import sys
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from services.assets import AssetService
from services.history import HistoryService
from services.storage import StorageService

PROJECT_ID = 'a' * 32
CHAT_ID = 'b' * 32


def history_fixture(root):
    root.mkdir(exist_ok=True)
    config = SimpleNamespace(
        data_dir=root, asset_dir=root / 'assets', projects_dir=root / 'projects',
        templates_dir=root / 'templates', template_asset_dir=root / 'templates' / 'assets',
        prompt_templates_file=root / 'templates' / 'prompt-templates.json',
        project_index_file=root / 'projects.json', backup_dir=root / 'backups',
        asset_types={'input', 'output'},
    )
    index = SimpleNamespace(
        _read_index=lambda: json.loads(config.project_index_file.read_text(encoding='utf-8')),
        _write_index=lambda data: config.project_index_file.write_text(json.dumps(data), encoding='utf-8'),
        _project_path=lambda project_id: config.projects_dir / project_id,
    )
    index._write_index({'projects': []})
    templates = SimpleNamespace(_read_prompt_templates=lambda: {})
    history = HistoryService(config, index)
    assets = AssetService(config, index, templates)
    assets.thumbnails = Mock()
    jobs = SimpleNamespace(conversations=SimpleNamespace(history=history), reindex_job_stores=Mock())
    storage = StorageService(config, index, jobs, None, None, templates)
    return history, assets, storage


def write_source(history, source_type, outputs):
    source_id = PROJECT_ID if source_type == 'project' else CHAT_ID
    if source_type == 'project':
        history.index._write_index({'projects': [{'id': source_id, 'name': 'Project'}]})
    path = history._source_path(history.config.data_dir, source_type, source_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {'generationLogs': [{'id': 'log', 'outputs': [{'id': str(i), 'url': url} for i, url in enumerate(outputs)]}]}
    path.write_text(json.dumps(payload), encoding='utf-8')
    return path


def add_project_images(history):
    source = write_source(history, 'project', ['/api/assets/output/a.png', '/api/assets/output/b.png'])
    paths = [history.config.asset_dir / 'output' / name for name in ('a.png', 'b.png')]
    paths[0].parent.mkdir(parents=True)
    for path in paths:
        path.write_bytes(path.name.encode())
    ids = {Path(item['url']).name: item['id'] for item in history.query()['items']}
    return paths, ids, source


def test_history_delete_restores_files_when_second_move_fails(tmp_path, monkeypatch):
    history, assets, _ = history_fixture(tmp_path)
    paths, ids, _ = add_project_images(history)
    history.set_favorite(ids['a.png'], True)
    replace = Path.replace

    def fail_second(path, target):
        if path == paths[1]:
            raise PermissionError('second file is locked')
        return replace(path, target)

    monkeypatch.setattr(Path, 'replace', fail_second)
    with pytest.raises(HTTPException, match='本地图片删除失败'):
        history.delete(list(ids.values()), True, assets)
    assert [path.read_bytes() for path in paths] == [b'a.png', b'b.png']
    assert set(paths[0].parent.iterdir()) == set(paths)
    assert {item['id'] for item in history.query()['items']} == set(ids.values())
    assert history.export_state() == {'favorites': [ids['a.png']], 'deleted_items': []}
    assets.thumbnails._invalidate.assert_not_called()


def test_history_delete_restores_files_when_database_rejects_update(tmp_path):
    import sqlite3

    history, assets, _ = history_fixture(tmp_path)
    paths, ids, _ = add_project_images(history)
    with history._database(tmp_path) as db:
        db.execute("CREATE TRIGGER reject_delete BEFORE INSERT ON deleted_items BEGIN SELECT RAISE(ABORT, 'delete rejected'); END")
    with pytest.raises(sqlite3.IntegrityError, match='delete rejected'):
        history.delete(list(ids.values()), True, assets)
    assert [path.read_bytes() for path in paths] == [b'a.png', b'b.png']
    assert history.export_state()['deleted_items'] == []


def test_history_delete_preserves_cross_source_reference_in_migrated_index(tmp_path):
    history, assets, _ = history_fixture(tmp_path)
    address = f'/api/conversations/{CHAT_ID}/assets/output/shared.png'
    chat = write_source(history, 'conversation', [address])
    write_source(history, 'project', [address.replace('shared', '%73hared') + '?cache=1'])
    path = chat.parent / 'assets' / 'output' / 'shared.png'
    path.parent.mkdir(parents=True)
    path.write_bytes(b'image')
    ids = {item['sourceType']: item['id'] for item in history.query()['items']}
    with history._database(tmp_path) as db:
        db.execute('DROP INDEX history_asset')
        db.execute('ALTER TABLE items DROP COLUMN asset_key')
    assert history.delete([ids['conversation']], True, assets) == {'deleted': [ids['conversation']]}
    assert path.read_bytes() == b'image'
    assert [item['id'] for item in history.query()['items']] == [ids['project']]


def test_history_backup_restores_favorites_deleted_items_and_older_assets(tmp_path):
    history, assets, storage = history_fixture(tmp_path / 'original')
    paths, ids, source = add_project_images(history)
    old_backup = storage.create_backup(False, True)
    history.set_favorite(ids['b.png'], True)
    assert history.delete([ids['a.png']], True, assets) == {'deleted': [ids['a.png']]}
    assert not paths[0].exists() and paths[1].exists()
    assert len(json.loads(source.read_text(encoding='utf-8'))['generationLogs'][0]['outputs']) == 2
    assert history.delete([ids['a.png']], True, assets) == {'deleted': [ids['a.png']]}
    assets.thumbnails._invalidate.assert_called_once()
    new_backup = storage.create_backup(False, True)
    imported, _, restore = history_fixture(tmp_path / 'restored')
    restore._restore_backup(new_backup, False, True)
    assert [(item['id'], item['favorite']) for item in imported.query()['items']] == [(ids['b.png'], True)]
    assert not (imported.config.asset_dir / 'output' / 'a.png').exists()

    legacy_backup = tmp_path / 'legacy.zip'
    with zipfile.ZipFile(old_backup) as archive, zipfile.ZipFile(legacy_backup, 'w') as legacy:
        for name in archive.namelist():
            if not name.endswith('/deleted_items.json'):
                legacy.writestr(name, archive.read(name))
    restore._restore_backup(legacy_backup, False, True)
    assert {item['id'] for item in imported.query()['items']} == set(ids.values())
    assert imported.export_state() == {'favorites': [], 'deleted_items': []}
    assert (imported.config.asset_dir / 'output' / 'a.png').read_bytes() == b'a.png'


def test_project_cleanup_protects_local_url_aliases_in_current_and_other_projects(tmp_path):
    history, assets, _ = history_fixture(tmp_path)
    source = write_source(history, 'project', ['/api/assets/output/shared.png'])
    source.write_text(json.dumps({'nodes': [{'data': {'image': '//canvas.test/api/assets/output/shared.png?v=1'}}]}), encoding='utf-8')
    urls = [f'/api/assets/output/{name}.png' for name in ('current', 'shared', 'unused')]
    files = [assets.asset_path('output', url.rsplit('/', 1)[-1]) for url in urls]
    files[0].parent.mkdir(parents=True)
    for path in files:
        path.write_bytes(b'image')
    existing = {'generationLogs': [{'outputs': [{'url': url} for url in urls]}]}
    payload = {'nodes': [{'data': {'image': 'https://canvas.test' + urls[0]}}]}
    with assets.stage_unreferenced_assets(urls, 'cleaning', history.index._read_index(), existing, payload) as staged:
        assert set(staged) == {files[2]}
    assert [path.exists() for path in files] == [True, True, False]
