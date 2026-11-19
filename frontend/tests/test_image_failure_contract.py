"""Narrow offline evidence protocol regressions; no paid requests."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from fastapi import HTTPException
from models import ImageGenerateRequest
from services.jobs import JobService
from services.upstream import UpstreamService


class ImageFailureContractTests(unittest.IsolatedAsyncioTestCase):
    def service(self):
        service = JobService.__new__(JobService)
        service.config = SimpleNamespace(settings_file='unused')
        service.settings = SimpleNamespace(load_settings=Mock(return_value={}))
        service.runtime = SimpleNamespace(generation_jobs={'original': {'status': 'generating', 'upstreamTasks': {'0': 'remote-id'}}}, generation_tasks={})
        service.persist_generation_job = AsyncMock()
        service.upstream = SimpleNamespace(resolve_image_platform=Mock(return_value={'protocol': 'apimart'}))
        return service

    async def poll_error(self, payload=None):
        upstream = UpstreamService.__new__(UpstreamService)
        upstream.request = AsyncMock(return_value=SimpleNamespace(is_success=True, json=lambda: payload))
        with patch('services.upstream.asyncio.sleep', new=AsyncMock()), patch('services.upstream.time.monotonic', side_effect=[0, 1] if payload else [0, 1000000000]):
            with self.assertRaises(HTTPException) as caught:
                await upstream.poll_apimart_task({'baseURL': 'https://offline', 'apiKey': 'offline'}, 'remote-id')
        return caught.exception

    async def test_remote_terminal_evidence_but_not_local_poll_timeout(self):
        for state in ('FAILED', 'CANCELED', 'TIMEOUT', 'REJECTED', 'EXPIRED'):
            with self.subTest(state=state):
                error = await self.poll_error({'data': {'status': state}})
                self.assertIs(getattr(error, 'failure_confirmed', False), True)
        error = await self.poll_error()
        self.assertEqual(error.status_code, 504)
        self.assertIs(getattr(error, 'failure_confirmed', False), False)

    async def test_job_serializes_failure_evidence_separately_from_retry_safety(self):
        remote = await self.poll_error({'data': {'status': 'FAILED'}})
        for error, confirmed in ((remote, True), (await self.poll_error(), False),
                                 (ValueError('parse failed'), False), (HTTPException(502, 'download failed'), False)):
            with self.subTest(error=str(error)):
                service = self.service()
                service.generate_image_result = AsyncMock(side_effect=error)
                await service.run_generation_job('original', ImageGenerateRequest(platformId='p', model='m', prompt='test'))
                job = service.runtime.generation_jobs['original']
                self.assertIs(job.get('failureConfirmed'), confirmed)
                self.assertIs(job['retrySafe'], False)
                self.assertEqual(job['upstreamTasks'], {'0': 'remote-id'})

    async def test_initial_preflight_400_and_404_are_retry_safe_without_remote_confirmation(self):
        for status in (400, 404):
            with self.subTest(status=status):
                service = self.service()
                service.upstream.resolve_image_platform.side_effect = HTTPException(status, 'invalid model')
                service.generate_image_result = AsyncMock()
                await service.run_generation_job('original', ImageGenerateRequest(platformId='p', model='m', prompt='test'))
                job = service.runtime.generation_jobs['original']
                self.assertIs(job.get('failureConfirmed'), False)
                self.assertIs(job['retrySafe'], True)
                service.generate_image_result.assert_not_awaited()

    async def test_resumed_remote_task_preflight_failure_remains_unknown(self):
        for status in (400, 404):
            with self.subTest(status=status):
                service = self.service()
                service.upstream.resolve_image_platform.side_effect = HTTPException(status, 'platform changed')
                service.generate_image_result = AsyncMock()
                await service.run_generation_job('original', ImageGenerateRequest(platformId='p', model='m', prompt='test'), {'0': 'remote-id'})
                job = service.runtime.generation_jobs['original']
                self.assertIs(job['retrySafe'], False)
                self.assertIs(job['failureConfirmed'], False)
                self.assertEqual(job['upstreamTasks'], {'0': 'remote-id'})
                service.generate_image_result.assert_not_awaited()

    async def test_mixed_all_failed_batch_cannot_promote_unknown_to_confirmed(self):
        service = self.service()
        service.upstream.convert_reference_to_data_url = AsyncMock(side_effect=lambda url, **kw: url)
        service.upstream.submit_apimart_task = AsyncMock(side_effect=['one', 'two'])
        service.upstream.poll_apimart_task = AsyncMock(side_effect=[await self.poll_error({'data': {'status': 'FAILED'}}), HTTPException(504, 'unknown')])
        await service.run_generation_job('original', ImageGenerateRequest(platformId='p', model='m', prompt='test', count=2))
        self.assertIs(service.runtime.generation_jobs['original'].get('failureConfirmed'), False)


if __name__ == '__main__':
    unittest.main()
