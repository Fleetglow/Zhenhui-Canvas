import asyncio
import logging
from contextlib import asynccontextmanager
from time import monotonic

from services.agent_skills import AgentSkills

from utils import (
    IMAGE_MIME_EXTENSIONS,
    asset_file_response,
    atomic_write_bytes,
    sniff_image_mime,
)

logger = logging.getLogger(__name__)

def build_lifespan(assets, config, index, jobs, runtime, upstream, inspiration_library, settings, storage):
    async def collect_thumbnails():
        started_at = monotonic()
        try:
            await assets.thumbnails.collect()
        except Exception:
            logger.exception("缩略图缓存清理失败")
        else:
            logger.info("缩略图缓存清理完成（%.1f 秒）", monotonic() - started_at)

    @asynccontextmanager
    async def lifespan(_app):
        # Acquire before migrations and task recovery; release after shutdown finishes.
        with storage.lock_current_directory():
            async with run(_app):
                yield

    @asynccontextmanager
    async def run(_app):
        logger.info("甄绘画布后端启动")
        logger.info(f"数据目录: {config.data_dir}")
        settings.remove_legacy_translation_settings()
        gc_task = inspiration_task = thumbnail_task = None
        _app.state.generation_jobs = runtime.generation_jobs
        _app.state.generation_tasks = runtime.generation_tasks
        _app.state.generation_job_cancels = runtime.generation_job_cancels
        _app.state.load_generation_job = jobs.generation_store.load
        _app.state.ensure_job_slot = jobs.ensure_job_slot
        _app.state.running_job_count = jobs.running_job_count
        _app.state.reserved_job_slots = runtime.reserved_job_slots
        _app.state.persist_generation_job = jobs.persist_generation_job
        _app.state.run_generation_job = jobs.run_generation_job
        _app.state.public_generation_job = jobs.generation_store.public
        _app.state.generate_image_result = jobs.generate_image_result
        _app.state.agent_chat_jobs = runtime.agent_chat_jobs
        _app.state.agent_chat_job_cancels = runtime.agent_chat_job_cancels
        _app.state.agent_chat_tasks = runtime.agent_chat_tasks
        _app.state.load_agent_chat_job = jobs.agent_chat_store.load
        _app.state.persist_agent_chat_job = jobs.persist_agent_chat_job
        _app.state.run_agent_chat_job = jobs.run_agent_chat_job
        _app.state.next_agent_request = jobs.next_agent_request
        _app.state.agent_run_lock = jobs.agent_run_lock
        _app.state.public_agent_chat_job = jobs.agent_chat_store.public
        _app.state.validate_task_source = jobs.validate_task_source
        _app.state.conversations = jobs.conversations
        _app.state.conversation_assets = assets.conversation_assets
        _app.state.asset_path = assets.asset_path
        _app.state.thumbnails = assets.thumbnails
        _app.state.atomic_write_bytes = atomic_write_bytes  # [P0-4] 供 api/asset.py 复用统一原子写
        _app.state.read_upload_limited = upstream.read_upload_limited
        _app.state.sniff_image_mime = sniff_image_mime
        # 注：image_media_type 不再经 app.state 暴露 —— api/asset.py 已统一改走 asset_file_response，
        # 留着它只会是一个没人用的死接口。
        _app.state.asset_file_response = asset_file_response
        _app.state.ASSET_TYPES = config.asset_types
        _app.state.IMAGE_MIME_EXTENSIONS = IMAGE_MIME_EXTENSIONS
        _app.state._read_index = index._read_index
        _app.state._write_index = index._write_index
        _app.state._require_indexed_project = index._require_indexed_project
        agent_skills = AgentSkills(config)
        agent_skills.migrate_legacy_skills()
        _app.state.list_agent_skills = agent_skills.list_skills
        _app.state.request_agent_with_fallback = jobs.request_agent_with_fallback
        try:
            started_at = monotonic()
            await jobs.restore_generation_jobs()
            await jobs.restore_agent_chat_jobs()
            for store, kind in ((jobs.generation_store, "image"), (jobs.agent_chat_store, "agent")):
                try:
                    await jobs.sync_conversation_jobs(store, kind)
                except Exception:
                    logger.exception("启动时补齐会话任务记录失败: %s", kind)
            jobs.reindex_job_stores()
            logger.info("任务恢复与索引完成（%.1f 秒）", monotonic() - started_at)
            # 对外服务前只需完成任务恢复，缩略图缓存清理在后台进行。
            thumbnail_task = asyncio.create_task(collect_thumbnails())
            gc_task = asyncio.create_task(jobs._job_gc_loop())
            inspiration_task = asyncio.create_task(inspiration_library.run())
            yield
        finally:
            tasks = [task for task in (gc_task, inspiration_task, thumbnail_task) if task]
            tasks += [task for task in (*runtime.generation_tasks.values(), *runtime.agent_chat_tasks.values())
                      if task and not task.done()]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await assets.thumbnails.close()
            logger.info("甄绘画布后端关闭")

    return lifespan
