"""Offline job/prompt regression tests. Run from repository root with unittest."""
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from models import ImageGenerateRequest
from services.jobs import JobService
from services.persistence import JobStore


class GenerationPromptTests(unittest.IsolatedAsyncioTestCase):
    def service(self, protocol='openai'):
        service = JobService.__new__(JobService)
        service.config = SimpleNamespace(settings_file='unused')
        service.settings = SimpleNamespace(load_settings=Mock(return_value={}))
        service.runtime = SimpleNamespace(generation_jobs={'job': {'status': 'generating'}}, generation_tasks={})
        service.persist_generation_job = AsyncMock()
        service.generated_image_dimensions = AsyncMock(return_value=(512, 512))
        service.upstream = SimpleNamespace(
            resolve_image_platform=Mock(return_value={'protocol': protocol}),
            convert_reference_to_data_url=AsyncMock(side_effect=lambda url, **kwargs: url),
            prepare_masked_images=Mock(return_value=('prepared-source', 'prepared-mask')),
            request_openai_image=AsyncMock(return_value={'type': 'b64', 'value': 'offline'}),
            save_base64_image_to_output=Mock(return_value='/output.png'),
            submit_apimart_task=AsyncMock(return_value='task'),
            poll_apimart_task=AsyncMock(return_value='/remote.png'),
            download_image_to_output=AsyncMock(return_value='/output.png'),
        )
        return service

    async def test_final_prompt_is_upstream_value_and_persisted_before_progress(self):
        for protocol in ('openai', 'apimart'):
            for background in (None, 'transparent'):
                with self.subTest(protocol=protocol, background=background):
                    service = self.service(protocol)
                    request = ImageGenerateRequest(platformId='offline', prompt='独立蒙版要求', model='offline', background=background,
                                                   mask='/mask.png', referenceImages=['/source.png'])
                    expected = request.prompt + ('\n透明背景' if background else '')
                    async def persist(_):
                        self.assertEqual(service.runtime.generation_jobs['job']['actualPrompt'], expected)
                    service.persist_generation_job.side_effect = persist
                    with patch('services.jobs.image_model_capabilities', return_value={'background': True, 'mask': True}):
                        await service.run_generation_job('job', request)
                    job = service.runtime.generation_jobs['job']
                    self.assertEqual(job['status'], 'success')
                    self.assertEqual(job['actualPrompt'], expected)
                    call = (service.upstream.request_openai_image if protocol == 'openai' else service.upstream.submit_apimart_task).call_args
                    self.assertEqual(call.args[2], expected)
                    self.assertEqual(call.kwargs['mask'], 'prepared-mask')
                    self.assertEqual(request.prompt, '独立蒙版要求')
                    self.assertEqual(request.mask, '/mask.png')
                    # Replay original request, not recorded final prompt.
                    with patch('services.jobs.image_model_capabilities', return_value={'background': True, 'mask': True}):
                        result = await service.generate_image_result(request)
                    self.assertEqual(result['actualPrompt'], expected)

    async def test_public_job_exposes_actual_prompt_as_known_field(self):
        store = JobStore.__new__(JobStore)
        store.public_exclude = frozenset({'request', 'upstreamTasks', 'projectId'})
        job = {'actualPrompt': '请求\n透明背景', 'request': {'prompt': '输入'}}
        self.assertIn('actualPrompt', store.KNOWN_FIELDS)
        self.assertEqual(store.public(job), {'actualPrompt': '请求\n透明背景'})

    async def test_error_keeps_final_prompt(self):
        service = self.service()
        service.upstream.request_openai_image.side_effect = RuntimeError('offline failure')
        request = ImageGenerateRequest(platformId='offline', prompt='输入', model='offline', background='transparent')
        with patch('services.jobs.image_model_capabilities', return_value={'background': True, 'mask': True}):
            await service.run_generation_job('job', request)
        self.assertEqual(service.runtime.generation_jobs['job']['status'], 'error')
        self.assertEqual(service.runtime.generation_jobs['job']['actualPrompt'], '输入\n透明背景')


if __name__ == '__main__':
    unittest.main()
