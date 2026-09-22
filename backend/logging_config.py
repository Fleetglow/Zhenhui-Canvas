import copy
import logging
import sys
from logging.handlers import RotatingFileHandler

import uvicorn
from utils import mask_payload, mask_secrets


class _MaskingFilter(logging.Filter):
    @staticmethod
    def _mask(value):
        if value is None or isinstance(value, (int, float, bool)):
            return value
        if isinstance(value, str):
            return mask_secrets(value)
        # httpx 是把 URL 对象直接当 %s 参数传进来的，凭据藏在 str(value) 里，
        # 只判断 isinstance(str) 会漏掉（实测过：日志里仍是 http://alice:s3cr3tP@host）。
        # [R-15] 结构化载荷（dict/list）走 mask_payload：str() 是单引号形态，
        # 只有键值规则能命中；json.dumps 的双引号形态能同时命中 JSON 规则，嵌套更深。
        # limit 放到 4000：日志侧不该与响应侧的 1000 字符截断混用，否则 httpx 的长
        # 结构化日志会被截掉尾部的诊断信息。
        return mask_payload(value, limit=4000)

    def filter(self, record):
        record.msg = self._mask(record.msg)
        if isinstance(record.args, dict):
            record.args = {key: self._mask(value) for key, value in record.args.items()}
        elif record.args:
            record.args = tuple(self._mask(item) for item in record.args)
        return True


class _MaskingFormatter(logging.Formatter):
    """[§6.6] 在格式化输出层统一脱敏，覆盖 msg / args / exc_text（traceback）。"""

    def format(self, record):
        return mask_secrets(super().format(record))


class _MaskingUvicornDefaultFormatter(uvicorn.logging.DefaultFormatter):
    """uvicorn 默认输出（含 uvicorn.error 的 traceback）的脱敏包装。"""

    def format(self, record):
        return mask_secrets(super().format(record))


class _MaskingUvicornAccessFormatter(uvicorn.logging.AccessFormatter):
    """uvicorn access 日志的脱敏包装（当前无密钥经 query string，属纵深防御）。"""

    def format(self, record):
        return mask_secrets(super().format(record))


def _build_uvicorn_log_config():
    """在 uvicorn 默认 LOGGING_CONFIG 基础上，把两个 formatter 换成脱敏版本。

    返回新 dict（deepcopy），不改动 uvicorn 的模块级常量。
    """
    log_config = copy.deepcopy(uvicorn.config.LOGGING_CONFIG)
    log_config["formatters"]["default"]["()"] = _MaskingUvicornDefaultFormatter
    log_config["formatters"]["access"]["()"] = _MaskingUvicornAccessFormatter
    return log_config


UVICORN_LOG_CONFIG = _build_uvicorn_log_config()

def configure_logging(config):
    log_file = config.app_config_dir / 'zhenhui-canvas.log'
    log_handlers = [logging.StreamHandler(sys.stdout)]
    _log_file_error = None
    try:
        log_handlers.append(RotatingFileHandler(log_file, encoding='utf-8', maxBytes=2_000_000, backupCount=3))
    except OSError as _error:
        # [P0-7] 配置目录不可写时，不能因为日志文件打不开就让应用在 import 期崩溃
        _log_file_error = _error
    logging.basicConfig(
        level=logging.INFO,
        format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
        handlers=log_handlers,
    )
    _third_party_masking = _MaskingFilter()
    for _logger_name in ("httpx", "httpcore"):
        logging.getLogger(_logger_name).addFilter(_third_party_masking)
    for _handler in log_handlers:
        _handler.addFilter(_third_party_masking)
    _MASKING_LOG_FORMAT = '%(asctime)s - %(name)s - %(levelname)s - %(message)s'
    _masking_formatter = _MaskingFormatter(_MASKING_LOG_FORMAT)
    for _handler in log_handlers:
        _handler.setFormatter(_masking_formatter)
    logger = logging.getLogger(__name__)
    if _log_file_error is not None:
        logger.warning("[P0-7] 日志文件不可写（%s）：%s；日志仅输出到控制台", log_file, _log_file_error)
    return log_handlers
