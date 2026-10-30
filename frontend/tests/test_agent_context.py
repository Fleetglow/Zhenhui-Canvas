"""Offline phase-two context contracts; never contacts real models."""
import asyncio
import json
import sys
import unittest
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
import httpx
from fastapi import HTTPException
from models import AgentChatRequest
from services.agent_runtime import AgentToolDispatcher
from services.jobs import JobService
from services.upstream import UpstreamService


def request(**kw):
    return AgentChatRequest.model_validate(dict(projectId='p', platformId='platform', model='model',
        message='读取整张画布', protocolVersion=3, **kw))


def canvas():
    return {'projectId': 'p', 'readAllowed': True, 'readAll': True, 'nodeCount': 999,
            'selectedNodeIds': [1, 2], 'nodes': [{'id': 1, 'type': 'text', 'data': {'text': 'one'}},
            {'id': 2, 'type': 'secret', 'data': {'text': 'SECRET'}}],
            'connections': [{'fromNodeId': 1, 'toNodeId': 2}]}


class AgentContextTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        network_guard = patch.object(httpx.AsyncClient, 'request', side_effect=AssertionError('REAL NETWORK FORBIDDEN'))
        network_guard.start()
        self.addCleanup(network_guard.stop)
        self.service = UpstreamService(None, None, None, None)
        self.service.get_agent_model_capacity = AsyncMock(return_value={
            'contextWindow': None, 'maxOutputTokens': None, 'source': 'unknown'})
        self.service.request = AsyncMock(return_value=httpx.Response(200, json={
            'choices': [{'message': {'content': json.dumps({'reply': 'ok', 'operations': []})}}]}))
        self.platform = {'baseURL': 'https://offline.invalid/v1', 'apiKey': 'test'}

    async def send(self, req):
        result = await self.service.request_openai_agent(self.platform, req)
        return result, self.service.request.call_args.kwargs['json']

    async def test_schema_accepts_long_history_and_internal_context(self):
        req = request(readScope={'mode': 'selection', 'allowedNodeIds': [1]},
                      toolContext=[{'step': 1, 'reply': 'kept'}], history=[{'role': 'user', 'content': 'x'}] * 80)
        self.assertEqual(len(req.history), 80)
        self.assertEqual(req.toolContext[0]['reply'], 'kept')

    async def test_scope_filters_initial_state_and_every_read_tool(self):
        self.service.request.return_value = httpx.Response(200, json={'choices': [{'message': {'content': json.dumps({
            'reply': 'ok', 'operations': [{'tool': t, 'args': {}} for t in (
                'canvas_get_state', 'canvas_list_nodes', 'canvas_get_node', 'canvas_read_connections',
                'canvas_read_selection', 'canvas_list_node_types')]})}}]})
        result, body = await self.send(request(readScope={'mode': 'selection', 'allowedNodeIds': [1]}, canvasContext=canvas(),
            attachments=[{'nodeId': 1, 'connections': canvas()['connections']}]))
        self.assertNotIn('SECRET', json.dumps(body, ensure_ascii=False))
        self.assertNotIn('secret', json.dumps(result.get('toolResults')))
        self.assertNotIn('toNodeId', json.dumps(body['messages'][1:]))
        state = result['toolResults'][0]['result']
        self.assertEqual(state['nodeCount'], 1)
        self.assertEqual(state['selectedNodeIds'], [1])
        self.assertEqual(result['contextMeta']['scope']['allowedNodeCount'], 1)

    async def test_attachments_union_and_absent_scope_never_default_all(self):
        result, body = await self.send(request(readScope={'mode': 'selection', 'allowedNodeIds': []},
            attachments=[{'nodeId': 1, 'text': 'attached'}], canvasContext=canvas()))
        self.assertEqual(result['contextMeta']['scope']['allowedNodeCount'], 1)
        raw = canvas(); raw.pop('readAllowed'); raw.pop('readAll'); raw['selectedNodeIds'] = []
        _, body = await self.send(request(canvasContext=raw))
        self.assertNotIn('SECRET', json.dumps(body))

    async def test_full_turns_metadata_and_unknown_capacity_output_limit(self):
        history = [item for i in range(16) for item in (
            {'role': 'user', 'content': f'old-{i}'}, {'role': 'assistant', 'content': f'reply-{i}',
            'operations': [{'tool': 'plan_update'}], 'results': [{'marker': f'result-{i}'}]})]
        result, body = await self.send(request(history=history))
        text = json.dumps(body, ensure_ascii=False)
        self.assertIn('old-0', text)
        self.assertIn('result-0', text)
        meta = result['contextMeta']
        self.assertEqual(meta['capacity'], {'contextWindow': None, 'maxOutputTokens': None, 'source': 'unknown'})
        self.assertEqual(meta['history']['includedTurns'], 16)
        self.assertEqual(meta['budget']['effectiveWindow'], 16384)
        self.assertEqual(body['max_tokens'], 2048)
        _, reasoning = await self.send(request().model_copy(update={'model': 'gpt-5-mini'}))
        self.assertEqual(reasoning['max_completion_tokens'], 2048)
        self.assertNotIn('max_tokens', reasoning)

    async def test_api_capacity_expands_budget_and_honors_output_limit(self):
        self.service.get_agent_model_capacity.return_value = {
            'contextWindow': 128000, 'maxOutputTokens': 1024, 'source': 'api'}
        result, body = await self.send(request(toolContext=[{'step': 1, 'result': 'x' * 60000}]))
        meta = result['contextMeta']
        self.assertEqual(meta['capacity']['source'], 'api')
        self.assertEqual(meta['budget']['effectiveWindow'], 128000)
        self.assertEqual(meta['budget']['outputReserved'], 1024)
        self.assertEqual(body['max_tokens'], 1024)
        self.assertIn('x' * 60000, json.dumps(body))
        self.assertNotIn('capacity_unknown', [row['code'] for row in meta['warnings']])

    async def test_actual_usage_keeps_missing_and_zero_distinct_from_estimates(self):
        payload = {'choices': [{'message': {'content': '{"reply":"ok","operations":[]}'}}]}
        for upstream_usage, expected in (
            ({'prompt_tokens': 50, 'completion_tokens': 7, 'total_tokens': 57,
              'prompt_tokens_details': {'cached_tokens': 20}},
             {'source': 'upstream', 'inputTokens': 50, 'outputTokens': 7, 'totalTokens': 57}),
            ({'prompt_tokens': 0},
             {'source': 'upstream', 'inputTokens': 0, 'outputTokens': None, 'totalTokens': None}),
            (None, {'source': 'unknown', 'inputTokens': None, 'outputTokens': None, 'totalTokens': None}),
        ):
            with self.subTest(usage=upstream_usage):
                response = deepcopy(payload)
                if upstream_usage is not None:
                    response['usage'] = upstream_usage
                self.service.request.return_value = httpx.Response(200, json=response)
                result, _ = await self.send(request())
                self.assertEqual(result['contextMeta']['usage'], expected)

    async def test_model_capacity_reads_only_exact_id_and_reuses_connection_cache(self):
        service = UpstreamService(None, None, None, None)
        service.request = AsyncMock(return_value=httpx.Response(200, json={'data': [
            {'id': 'other', 'context_length': 999999},
            {'id': 'model', 'context_length': 128000, 'context_window': 96000,
             'top_provider': {'context_length': 64000, 'max_completion_tokens': 1024}},
        ]}))
        capacity = await service.get_agent_model_capacity(self.platform, 'model')
        self.assertEqual(capacity, {'contextWindow': 64000, 'maxOutputTokens': 1024, 'source': 'api'})
        self.assertEqual(await service.get_agent_model_capacity(self.platform, 'model'), capacity)
        self.assertEqual(service.request.await_count, 1)
        unknown = await service.get_agent_model_capacity(self.platform, 'gpt-4o')
        self.assertIsNone(unknown['contextWindow'])
        self.assertEqual(unknown['source'], 'unknown')
        self.assertEqual(service.request.await_count, 1)

    async def test_atomic_history_trimming_and_required_overflow_is_local(self):
        history = [{'role': 'assistant', 'content': 'orphan'}]
        history += [{'role': 'user', 'content': 'old-user'}, {'role': 'assistant', 'content': 'x' * 40000}]
        history += [{'role': 'user', 'content': 'new-user'}, {'role': 'assistant', 'content': 'new-reply'}]
        result, body = await self.send(request(history=history))
        text = json.dumps(body)
        self.assertNotIn('old-user', text)
        self.assertIn('new-reply', text)
        self.assertTrue(result['contextMeta']['history']['legacyIncomplete'])
        self.assertEqual(result['contextMeta']['history']['omittedTurns'], 1)
        self.service.request.reset_mock()
        with self.assertRaises(HTTPException) as caught:
            await self.send(request(toolContext=[{'step': 1, 'result': 'x' * 60000}]))
        self.assertEqual(caught.exception.status_code, 400)
        self.service.request.assert_not_awaited()

    async def test_canvas_budget_does_not_claim_omitted_node_read(self):
        context = canvas(); context['nodes'][0]['data']['text'] = 'x' * 50000
        self.service.request.return_value = httpx.Response(200, json={'choices': [{'message': {'content': json.dumps({
            'reply': 'ok', 'operations': [{'tool': 'canvas_get_state', 'args': {}}]})}}]})
        result, body = await self.send(request(readScope={'mode': 'all', 'allowedNodeIds': [1, 2]}, canvasContext=context))
        self.assertGreater(result['contextMeta']['scope']['omittedNodeCount'], 0)
        self.assertNotIn('x' * 100, json.dumps(body))
        self.assertEqual(result['toolResults'][0]['result']['nodeCount'], result['contextMeta']['scope']['includedNodeCount'])

    async def test_explicit_reread_prioritizes_scoped_node_over_optional_history(self):
        context = canvas(); context['nodes'][0]['data']['text'] = 'READBACK_MARKER' + 'x' * 8000
        history = [{'role': 'user', 'content': 'old'}, {'role': 'assistant', 'content': 'h' * 14000}]
        base = request(canvasContext=context, history=history, readScope={'mode': 'selection', 'allowedNodeIds': [1]})
        initial, _ = await self.send(base)
        self.assertEqual(initial['contextMeta']['scope']['includedNodeCount'], 0)
        self.service.request.return_value = httpx.Response(200, json={'choices': [{'message': {'content': json.dumps({
            'reply': 'ok', 'operations': [{'tool': 'canvas_get_node', 'args': {'nodeId': 1}}]})}}]})
        result, body = await self.send(base.model_copy(update={'toolContext': [{'step': 1,
            'operations': [{'tool': 'canvas_get_node', 'args': {'nodeId': 1}}], 'toolResults': [{'found': False, 'omittedByBudget': True}]}]}))
        self.assertEqual(result['contextMeta']['scope']['includedNodeCount'], 1)
        self.assertTrue(result['toolResults'][0]['result']['found'])
        self.assertIn('READBACK_MARKER', json.dumps(body))
        self.assertNotIn('SECRET', json.dumps(body))

    async def test_image_estimate_ignores_base64_length(self):
        self.service.convert_reference_to_data_url = AsyncMock(return_value='data:image/png;base64,' + 'A' * 100000)
        one, _ = await self.send(request(attachments=[{'nodeId': 1, 'imageUrls': ['/api/assets/test.png']}]))
        self.service.convert_reference_to_data_url.return_value = 'data:image/png;base64,AAAA'
        two, _ = await self.send(request(attachments=[{'nodeId': 1, 'imageUrls': ['/api/assets/test.png']}]))
        self.assertTrue(one['contextMeta']['estimate']['imageEstimateUncertain'])
        self.assertEqual(one['contextMeta']['estimate']['inputTokens'], two['contextMeta']['estimate']['inputTokens'])

    async def test_invalid_active_image_fails_locally_instead_of_silent_drop(self):
        with self.assertRaises(HTTPException) as caught:
            await self.send(request(attachments=[{'nodeId': 'upload-1', 'imageUrls': ['https://outside.invalid/p.png']}]))
        self.assertEqual(caught.exception.status_code, 400)
        self.service.request.assert_not_awaited()

    async def test_fallback_recomputes_metadata_for_actual_model(self):
        service = JobService.__new__(JobService)
        service.runtime = SimpleNamespace(agent_chat_jobs={})
        service.config = SimpleNamespace(settings_file='offline')
        service.settings = SimpleNamespace(load_settings=lambda _: {})
        self.service.resolve_text_platform = lambda *_: self.platform
        service.upstream = self.service
        self.service.request.side_effect = [httpx.Response(503, json={'error': {'message': 'offline'}}),
            httpx.Response(200, json={'choices': [{'message': {'content': '{"reply":"ok","operations":[]}'}}]})]
        result = await service.request_agent_with_fallback(request(fallbackTextModels=[{'platformId': 'second', 'model': 'gpt-5-mini'}]))
        self.assertEqual(result['contextMeta']['model'], {'platformId': 'second', 'model': 'gpt-5-mini'})
        self.assertEqual(self.service.request.call_args.kwargs['json']['max_completion_tokens'], 2048)

    def fallback_job(self, upstream, req):
        service = JobService.__new__(JobService)
        job = {'request': req.model_dump(), 'currentRequest': req.model_dump(), 'step': 0, 'events': []}
        service.runtime = SimpleNamespace(agent_chat_jobs={'j': job})
        service.config = SimpleNamespace(settings_file='offline')
        service.settings = SimpleNamespace(load_settings=lambda _: {})
        upstream.resolve_text_platform = lambda *_: self.platform
        service.upstream = upstream
        service.persist_agent_chat_job = AsyncMock()
        return service, job

    async def test_local_budget_skips_small_candidate_and_posts_only_large(self):
        for auto, large_window in ((True, 128000), (True, 500), (False, 128000)):
            with self.subTest(auto=auto, large_window=large_window):
                upstream = UpstreamService(None, None, None, None)
                posted = []
                async def network(mode, method, url, **kw):
                    if method == 'GET':
                        return httpx.Response(200, json={'data': [
                            {'id': 'small', 'context_length': 500},
                            {'id': 'large', 'context_length': large_window}]})
                    posted.append(kw['json']['model'])
                    return httpx.Response(200, json={'choices': [{'message': {'content': '{"reply":"ok","operations":[]}'}}]})
                upstream.request = AsyncMock(side_effect=network)
                req = request(autoModel=auto, fallbackTextModels=[{'platformId': 'second', 'model': 'large'}]).model_copy(update={'model': 'small'})
                service, job = self.fallback_job(upstream, req)
                if auto and large_window == 128000:
                    result = await service.request_agent_with_fallback(req, 'j')
                    self.assertEqual(posted, ['large'])
                    self.assertEqual(result['model'], {'platformId': 'second', 'model': 'large'})
                    self.assertEqual(result['contextMeta']['capacity']['contextWindow'], 128000)
                else:
                    with self.assertRaises(HTTPException) as caught:
                        await service.request_agent_with_fallback(req, 'j')
                    self.assertEqual(caught.exception.status_code, 400)
                    self.assertIn('预算', caught.exception.detail)
                    self.assertEqual(posted, [])
                attempts = [e['model'] for e in job['events'] if e['type'] in {'model_attempt', 'model_switch'}]
                self.assertEqual(attempts, ['small', 'large'] if auto else ['small'])

    async def test_failed_business_parse_records_usage_without_changing_http_error(self):
        for choices, detail in (([{'message': {'content': 'NOT_JSON'}}], None), ([], '文本生成接口没有返回有效内容')):
            with self.subTest(choices=choices):
                response = httpx.Response(200, json={'usage': {'prompt_tokens': 10, 'completion_tokens': 5, 'total_tokens': 15}, 'choices': choices})
                response.json = Mock(wraps=response.json)
                self.service.request.return_value = response
                req = request(autoModel=False)
                service, job = self.fallback_job(self.service, req)
                with self.assertRaises(HTTPException) as caught:
                    await service.request_agent_with_fallback(req, 'j')
                self.assertEqual(caught.exception.status_code, 502)
                if detail:
                    self.assertEqual(caught.exception.detail, detail)
                response.json.assert_called_once_with()
                failed = next(e for e in job['events'] if e['type'] == 'model_failed')
                self.assertEqual(failed.get('usage'), {'source': 'upstream', 'inputTokens': 10, 'outputTokens': 5, 'totalTokens': 15})
                self.assertEqual((failed['platformId'], failed['model']), ('platform', 'model'))
                self.assertNotIn('agent_step', [e['type'] for e in job['events']])

    async def test_failed_usage_and_successful_fallback_usage_are_separate(self):
        for second in ('success', 'network', 'missing'):
            with self.subTest(second=second):
                first = httpx.Response(200, json={'usage': {'prompt_tokens': 10, 'completion_tokens': 5, 'total_tokens': 15},
                    'choices': [{'message': {'content': 'NOT_JSON'}}]})
                payload = {'choices': [{'message': {'content': '{"reply":"ok","operations":[]}' if second == 'success' else 'NOT_JSON'}}]}
                if second == 'success':
                    payload['usage'] = {'prompt_tokens': 2, 'completion_tokens': 1, 'total_tokens': 3}
                self.service.request.side_effect = [first, httpx.ConnectError('offline') if second == 'network' else httpx.Response(200, json=payload)]
                req = request(fallbackTextModels=[{'platformId': 'second', 'model': 'other'}])
                service, job = self.fallback_job(self.service, req)
                if second == 'success':
                    await service.request_agent_with_fallback(req, 'j')
                else:
                    with self.assertRaises(HTTPException):
                        await service.request_agent_with_fallback(req, 'j')
                usage_events = [e for e in job['events'] if e['type'] in {'model_failed', 'agent_step'}]
                self.assertEqual(len(usage_events), 2)
                self.assertEqual(usage_events[0].get('usage', {}).get('totalTokens'), 15)
                self.assertEqual((usage_events[1]['platformId'], usage_events[1]['model']), ('second', 'other'))
                self.assertEqual(usage_events[1].get('usage'),
                    {'source': 'upstream', 'inputTokens': 2, 'outputTokens': 1, 'totalTokens': 3} if second == 'success' else
                    {'source': 'unknown', 'inputTokens': None, 'outputTokens': None, 'totalTokens': None})

    async def test_old_capacity_refresh_cannot_replace_manual_result(self):
        for old_outcome in ('success', 'failure', 'timeout'):
            with self.subTest(old_outcome=old_outcome):
                upstream = UpstreamService(None, None, None, None)
                started, release = asyncio.Event(), asyncio.Event()
                calls = 0
                async def network(*args, **kw):
                    nonlocal calls
                    calls += 1
                    if calls == 1:
                        started.set()
                        await release.wait()
                        if old_outcome == 'failure':
                            raise httpx.ReadTimeout('old automatic timeout')
                        if old_outcome == 'timeout':
                            raise asyncio.TimeoutError()
                        window = 8000
                    else:
                        window = 128000
                    return httpx.Response(200, json={'data': [{'id': 'model', 'context_length': window}]})
                upstream.request = AsyncMock(side_effect=network)
                old = asyncio.create_task(upstream.get_agent_model_capacity(self.platform, 'model'))
                await asyncio.wait_for(started.wait(), 1)
                manual = await upstream.fetch_model_list(self.platform['baseURL'], self.platform['apiKey'])
                self.assertEqual(manual['metadata']['model']['contextWindow'], 128000)
                release.set()
                old_result = await old
                after = await upstream.get_agent_model_capacity(self.platform, 'model')
                self.assertEqual(after['contextWindow'], 128000)
                self.assertEqual(old_result['contextWindow'], 128000)
                self.assertEqual(calls, 2)

    async def test_manual_start_revokes_old_write_before_manual_finishes(self):
        upstream = UpstreamService(None, None, None, None)
        old_started, old_release = asyncio.Event(), asyncio.Event()
        manual_started, manual_release = asyncio.Event(), asyncio.Event()
        calls = 0
        async def network(*args, **kw):
            nonlocal calls
            calls += 1
            if calls == 1:
                old_started.set()
                await old_release.wait()
                window = 8000
            else:
                manual_started.set()
                await manual_release.wait()
                window = 128000
            return httpx.Response(200, json={'data': [{'id': 'model', 'context_length': window}]})
        upstream.request = AsyncMock(side_effect=network)
        old = asyncio.create_task(upstream.get_agent_model_capacity(self.platform, 'model'))
        await asyncio.wait_for(old_started.wait(), 1)
        manual = asyncio.create_task(upstream.fetch_model_list(self.platform['baseURL'], self.platform['apiKey']))
        await asyncio.wait_for(manual_started.wait(), 1)
        try:
            old_release.set()
            await old
            current = await upstream.get_agent_model_capacity(self.platform, 'model')
            self.assertIsNone(current['contextWindow'])
        finally:
            manual_release.set()
            await manual
        self.assertEqual((await upstream.get_agent_model_capacity(self.platform, 'model'))['contextWindow'], 128000)

    async def test_uploaded_attachment_is_not_dropped_for_non_numeric_id(self):
        _, body = await self.send(request(attachments=[{'nodeId': 'upload-1', 'type': 'image-upload', 'text': 'uploaded-file'}]))
        self.assertIn('uploaded-file', json.dumps(body))

    async def test_structured_history_cannot_smuggle_outside_node_or_edge(self):
        history = [{'role': 'user', 'content': 'past'}, {'role': 'assistant', 'content': 'past reply',
            'results': [{'result': {'node': {'id': 2, 'type': 'secret', 'data': {'text': 'HIDDEN_NODE'}},
                                  'connections': canvas()['connections']}}]}]
        _, body = await self.send(request(history=history, readScope={'mode': 'selection', 'allowedNodeIds': [1]}))
        self.assertNotIn('HIDDEN_NODE', json.dumps(body))
        self.assertNotIn('toNodeId', json.dumps(body['messages'][1:]))

    async def test_repeated_read_calls_have_distinct_stable_operation_ids(self):
        service = JobService.__new__(JobService)
        job = {'request': request().model_dump(), 'currentRequest': request().model_dump(), 'step': 0}
        service.runtime = SimpleNamespace(agent_chat_jobs={'j': job})
        service.persist_agent_chat_job = AsyncMock()
        result = {'reply': 'ok', 'operations': [{'tool': 'canvas_get_node', 'args': {'nodeId': 1}}] * 2,
            'toolChecks': [{'tool': 'canvas_get_node', 'result': {}, 'ok': True}] * 2,
            'toolResults': [{'tool': 'canvas_get_node', 'result': {}} for _ in range(2)]}
        await service._record_agent_step('j', result)
        ids = [row['operationId'] for row in result['toolResults']]
        self.assertEqual(len(set(ids)), 2)
        job['result'] = result
        continued = service.next_agent_request(job, {})
        self.assertEqual(len(continued.toolContext[0]['toolResults']), 2)

    async def test_failed_read_does_not_shift_next_successful_read_id(self):
        service = JobService.__new__(JobService)
        req = request(canvasContext=canvas(), readScope={'mode': 'all', 'allowedNodeIds': [1, 2]})
        job = {'request': req.model_dump(), 'currentRequest': req.model_dump(), 'step': 0}
        service.runtime = SimpleNamespace(agent_chat_jobs={'j': job})
        service.persist_agent_chat_job = AsyncMock()
        failed = {'tool': 'canvas_get_node', 'args': {'nodeId': 1}}
        good = {'tool': 'canvas_get_node', 'args': {'nodeId': 2}}
        result = {'reply': 'ok', 'operations': [good],
            'toolChecks': [{'tool': failed['tool'], 'ok': False, 'operation': failed},
                           {'tool': good['tool'], 'ok': True, 'operation': good, 'result': {'found': True}}],
            'toolResults': [{'tool': failed['tool'], 'ok': False}, {'tool': good['tool'], 'ok': True}]}
        await service._record_agent_step('j', result)
        self.assertEqual(result['operations'][0]['operationId'], result['toolResults'][1]['operationId'])

    def test_continuations_freeze_scope_keep_message_results_and_answers(self):
        first = request(readScope={'mode': 'selection', 'allowedNodeIds': [1]}, canvasContext=canvas())
        job = {'request': first.model_dump(), 'currentRequest': first.model_dump(), 'step': 1,
               'result': {'reply': 'first', 'operations': [{'tool': 'canvas_get_node', 'operationId': '1-0', 'args': {'nodeId': 1}}],
                          'toolResults': [{'operationId': '1-0', 'tool': 'canvas_get_node', 'result': {'text': 'r' * 11000}}]},
               'pendingOperations': []}
        service = JobService.__new__(JobService)
        second = service.next_agent_request(job, canvas())
        self.assertEqual(second.message, first.message)
        self.assertEqual(second.readScope.allowedNodeIds, [1])
        self.assertEqual([n['id'] for n in second.canvasContext['nodes']], [1])
        self.assertIn('r' * 11000, json.dumps(second.toolContext))
        repeated = service.next_agent_request(job, canvas())
        self.assertEqual(repeated.toolContext, second.toolContext)
        job.update(currentRequest=second.model_dump(), step=2, result={'reply': 'question',
            'operations': [{'tool': 'ask_user', 'args': {'question': 'which?'}}]})
        third = service.next_agent_request(job, canvas(), 'answer')
        self.assertEqual(third.message, first.message)
        self.assertIn('r' * 11000, json.dumps(third.toolContext))
        self.assertEqual(third.toolContext[-1]['answer'], 'answer')


if __name__ == '__main__':
    unittest.main()
