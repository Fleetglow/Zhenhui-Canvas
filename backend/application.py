"""Explicit per-application services, shared by assembly and embedding callers."""
from dataclasses import dataclass
from logging import Handler

from fastapi import FastAPI
from services.assets import AssetService
from services.conversations import ConversationService
from services.history import HistoryService
from services.index import ProjectIndex
from services.jobs import JobService
from services.persistence import JobPersistence
from services.settings import SettingsService
from services.sse import SSEService
from services.storage import StorageService
from services.templates import TemplateService
from services.upstream import UpstreamService
from state import RuntimeState
from utils.config import AppConfig


@dataclass
class Application:
    app: FastAPI
    config: AppConfig
    runtime: RuntimeState
    index: ProjectIndex
    sse: SSEService
    settings: SettingsService
    templates: TemplateService
    assets: AssetService
    persistence: JobPersistence
    upstream: UpstreamService
    jobs: JobService
    storage: StorageService
    log_handlers: list[Handler]
    conversations: ConversationService | None = None
    history: HistoryService | None = None
