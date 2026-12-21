"""FastAPI composition root; business modules never import this entry point."""
import signal
import sys
from pathlib import Path

# Windows 启动器只给后端进程组发 Ctrl+Break；转给 Uvicorn 的正常退出处理。
if __name__ == "__main__" and sys.platform == "win32":
    signal.signal(signal.SIGBREAK, lambda *_: signal.raise_signal(signal.SIGINT))

# Resolve backend modules for both direct execution and the desktop entry point.
sys.path.insert(0, str(Path(__file__).resolve().parent))

import uvicorn
from api import agent, asset, generation
from application import Application
from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from lifecycle import build_lifespan
from logging_config import UVICORN_LOG_CONFIG, configure_logging
from middleware.error_handler import (
    general_exception_handler,
    http_exception_handler,
    validation_error_handler,
)
from middleware.security import (
    CrossSiteGuardMiddleware,
    RequestSizeLimitMiddleware,
    SecurityHeadersMiddleware,
)
from routes import inspiration, misc, projects, conversations as conversation_routes, history as history_routes
from routes import settings as settings_routes
from routes import storage as storage_routes
from routes import upstream as upstream_routes
from services.assets import AssetService
from services.conversations import ConversationService
from services.history import HistoryService
from services.index import ProjectIndex
from services.inspiration_library import InspirationLibrary
from services.jobs import JobService
from services.persistence import JobPersistence
from services.settings import SettingsService
from services.sse import SSEService
from services.storage import StorageService
from services.templates import TemplateService
from services.upstream import UpstreamService
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.trustedhost import TrustedHostMiddleware
from state import RuntimeState
from utils.config import AppConfig


def create_application(config: AppConfig | None = None) -> Application:
    config = config if config is not None else AppConfig.load()
    # Preserve storage degradation so the UI can start and offer directory recovery.
    config.initialize_storage()
    runtime = RuntimeState()
    log_handlers = configure_logging(config)
    app = FastAPI(title="ZhenHui Canvas API", version="0.1.0")
    index = ProjectIndex(config, runtime)
    sse = SSEService(runtime)
    settings = SettingsService(config, runtime)
    templates = TemplateService(config, index)
    assets = AssetService(config, index, templates)
    persistence = JobPersistence(config, runtime, index)
    upstream = UpstreamService(app, assets, config, settings)
    history = HistoryService(config, index)
    conversations = ConversationService(config, history)
    jobs = JobService(assets, config, persistence, runtime, settings, upstream, conversations)
    storage = StorageService(config, index, jobs, settings, sse, templates)
    inspiration_library = InspirationLibrary(config)
    app.router.lifespan_context = build_lifespan(assets, config, index, jobs, runtime, upstream, inspiration_library, settings, storage)

    app.include_router(generation.router)
    app.include_router(agent.router)
    app.include_router(asset.router)
    app.include_router(inspiration.build_router(inspiration_library))
    app.include_router(projects.build_router(assets, index, runtime, sse, history))
    app.include_router(conversation_routes.build_router(conversations, runtime, config, settings, upstream))
    app.include_router(history_routes.build_router(history, assets))
    app.include_router(settings_routes.build_router(config, runtime, settings, sse))
    app.include_router(storage_routes.build_router(config, runtime, storage, templates, upstream, assets.thumbnails, history))
    app.include_router(misc.build_router(config, index, settings, sse))
    app.include_router(upstream_routes.build_router(app, config, settings, upstream))

    # Registration order is contractual: later middleware wraps earlier middleware.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1:3004", "http://localhost:3004"],
        allow_credentials=True, allow_methods=["*"], allow_headers=["*"],
        expose_headers=["X-Backup-Password-Required"],
    )
    app.add_middleware(RequestSizeLimitMiddleware)
    app.add_middleware(CrossSiteGuardMiddleware)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(HTTPException, http_exception_handler)
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)
    app.add_exception_handler(Exception, general_exception_handler)
    return Application(
        app, config, runtime, index, sse, settings, templates, assets,
        persistence, upstream, jobs, storage, log_handlers, conversations, history,
    )


application = create_application()
app = application.app

if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)

    class LocalServer(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets=sockets)
            if self.started:
                port = self.servers[0].sockets[0].getsockname()[1]
                print(f"ZHENHUI_READY {port}", flush=True)

    server = LocalServer(uvicorn.Config(
        app, host="127.0.0.1", port=parser.parse_args().port, log_config=UVICORN_LOG_CONFIG,
    ))
    server.run()
    sys.exit(0 if server.started else 1)
