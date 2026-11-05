"""Offline regression tests for the real Agent receipt handler."""
import asyncio
import json
from copy import deepcopy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from fastapi import HTTPException
from api.agent import _image_generation_error, report_agent_operation
from models import AgentOperationResult
from services.agent_runtime import MAX_AGENT_ROUNDS
from services.common import _snapshot_job
from services.jobs import JobService


class AgentReceiptTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.job = {
            'request': {'protocolVersion': 3}, 'projectId': 'project',
            'status': 'waiting_client', 'step': 1, 'round': 1,
            'pendingOperations': [self.operation('op')], 'events': [], 'toolHistory': [],
        }
        self.lock = asyncio.Lock()
        self.saved = None
        self.fail_writes = 0
        self.release = asyncio.Event()
        self.started = []
        self.tasks = []

        async def persist(_):
            if self.fail_writes:
                self.fail_writes -= 1
                raise OSError('offline disk failure')
            self.saved = deepcopy(self.job)

        async def run(job_id, request):
            self.started.append((job_id, request))
            await self.release.wait()

        self.state = SimpleNamespace(
            load_agent_chat_job=Mock(side_effect=lambda _: self.job),
            agent_run_lock=lambda _: self.lock,
            persist_agent_chat_job=AsyncMock(side_effect=persist),
            next_agent_request=Mock(return_value=object()),
            run_agent_chat_job=run, agent_chat_tasks={},
        )
        self.req = SimpleNamespace(app=SimpleNamespace(state=self.state))

    async def asyncTearDown(self):
        self.release.set()
        tasks = set(self.tasks + list(self.state.agent_chat_tasks.values()))
        if tasks:
            await asyncio.gather(*tasks)

    def operation(self, op):
        return {'operationId': op, 'executionId': 'exec-' + op,
                'status': 'executing', 'tool': 'create_node', 'args': {}}

    async def report(self, op='op', success=True, result=None,
                     execution_id=None, project='project', job_id='job'):
        return await report_agent_operation(job_id, AgentOperationResult(
            operationId=op, executionId=execution_id or 'exec-' + op, success=success,
            result={'nodeId': 'node'} if result is None else result,
            canvasContext={'projectId': project},
        ), self.req)

    async def assert_conflict(self, **kwargs):
        with self.assertRaises(HTTPException) as caught:
            await self.report(**kwargs)
        self.assertEqual(caught.exception.status_code, 409)

    async def test_creation_receipt_extends_only_returned_ids_and_terminal_ledger(self):
        self.job.update(readScope={'mode': 'selection', 'allowedNodeIds': [1]},
            round=MAX_AGENT_ROUNDS, toolContext=[{'step': 1, 'reply': 'create', 'operations': [], 'toolResults': []}])
        payload = AgentOperationResult(operationId='op', executionId='exec-op', success=True,
            result={'nodeId': 3}, canvasContext={'projectId': 'project', 'nodes': [{'id': 1}, {'id': 2}, {'id': 3}]})
        await report_agent_operation('job', payload, self.req)
        self.assertEqual(self.job['readScope']['allowedNodeIds'], [1, 3])
        results = self.job['toolContext'][0]['toolResults']
        self.assertEqual(results, [{'operationId': 'op', 'tool': 'create_node', 'success': True, 'result': {'nodeId': 3}}])
        before = deepcopy(self.job)
        await report_agent_operation('job', payload, self.req)
        self.assertEqual(self.job, before)

    async def test_failed_or_noncreation_receipt_never_expands_scope(self):
        self.job.update(readScope={'mode': 'selection', 'allowedNodeIds': [1]}, round=MAX_AGENT_ROUNDS)
        self.job['pendingOperations'][0]['tool'] = 'update_node'
        payload = AgentOperationResult(operationId='op', executionId='exec-op', success=True,
            result={'nodeId': 2}, canvasContext={'projectId': 'project', 'nodes': [{'id': 1}, {'id': 2}]})
        await report_agent_operation('job', payload, self.req)
        self.assertEqual(self.job['readScope']['allowedNodeIds'], [1])
        self.job.update(status='waiting_client', pendingOperations=[self.operation('failed')])
        await self.report('failed', success=False, result={'nodeId': 2})
        self.assertEqual(self.job['readScope']['allowedNodeIds'], [1])

    async def test_last_receipt_retries_failed_persist_and_schedules_once(self):
        self.fail_writes = 1
        with self.assertRaisesRegex(OSError, 'offline disk failure'):
            await self.report()
        self.assertFalse(self.state.agent_chat_tasks)
        await asyncio.gather(self.report(), self.report())
        await asyncio.sleep(0)
        self.assertIsNotNone(self.saved)
        self.assertEqual(self.saved['status'], 'generating')
        self.assertEqual(len(self.started), 1)
        self.assertEqual(len(self.job['events']), 1)
        self.assertEqual(len(self.job['toolHistory']), 1)

    async def test_concurrent_identical_receipts_schedule_once(self):
        results = await asyncio.gather(self.report(), self.report(), self.report())
        self.assertTrue(all(result['ok'] for result in results))
        await asyncio.sleep(0)
        self.assertEqual(len(self.started), 1)
        self.assertEqual(len(self.job['events']), 1)
        self.assertEqual(len(self.job['toolHistory']), 1)

    async def test_retry_still_raises_when_persistence_keeps_failing(self):
        self.fail_writes = 2
        for _ in range(2):
            with self.assertRaisesRegex(OSError, 'offline disk failure'):
                await self.report()
        self.assertFalse(self.state.agent_chat_tasks)
        self.assertEqual(len(self.job['toolHistory']), 1)
        await self.report()
        await asyncio.sleep(0)
        self.assertEqual(len(self.started), 1)

    async def test_stop_during_persist_does_not_schedule_continuation(self):
        async def stop(_):
            self.job['status'] = 'cancelled'
        self.state.persist_agent_chat_job.side_effect = stop
        await self.report()
        self.assertEqual(self.job['status'], 'cancelled')
        self.assertFalse(self.state.agent_chat_tasks)

    async def test_nonfinal_receipt_retries_persist_without_duplicate_history(self):
        self.job['pendingOperations'].append(self.operation('second'))
        self.fail_writes = 1
        with self.assertRaises(OSError):
            await self.report()
        self.assertEqual(await self.report(), {'ok': True, 'status': 'waiting_client'})
        self.assertIsNotNone(self.saved)
        self.assertEqual(self.saved['pendingOperations'][0]['status'], 'reported')
        self.assertFalse(self.state.agent_chat_tasks)
        self.assertEqual(len(self.job['toolHistory']), 1)
        await self.report('second')
        await asyncio.sleep(0)
        self.assertEqual(len(self.started), 1)

    async def test_conflicting_duplicate_is_rejected(self):
        await self.report()
        await self.assert_conflict(success=False)
        await self.assert_conflict(result={'nodeId': 'different'})
        self.assertEqual(len(self.job['events']), 1)

    async def test_old_task_still_in_finally_does_not_block_retry(self):
        old_task = asyncio.create_task(self.release.wait())
        self.tasks.append(old_task)
        self.state.agent_chat_tasks['job'] = old_task
        self.fail_writes = 1
        with self.assertRaises(OSError):
            await self.report()
        await self.report()
        new_task = self.state.agent_chat_tasks['job']
        self.assertIsNot(new_task, old_task)
        await self.report()
        self.assertIs(self.state.agent_chat_tasks['job'], new_task)
        await asyncio.sleep(0)
        self.assertEqual(len(self.started), 1)

    async def test_stopped_jobs_are_not_revived_by_new_or_duplicate_receipts(self):
        for status in ('interrupted', 'cancelled'):
            for reported in (False, True):
                with self.subTest(status=status, reported=reported):
                    self.job['status'] = status
                    self.job['pendingOperations'][0].update(
                        status='reported' if reported else 'executing',
                        success=True, result={'nodeId': 'node'},
                    )
                    await self.assert_conflict()
        self.assertFalse(self.state.agent_chat_tasks)
        self.state.persist_agent_chat_job.assert_not_awaited()

    async def test_terminal_persist_failure_can_be_retried_without_continuation(self):
        for terminal in ('success', 'error'):
            with self.subTest(terminal=terminal):
                self.job['status'] = 'waiting_client'
                self.job['round'] = MAX_AGENT_ROUNDS
                op = 'op-' + terminal
                self.job['pendingOperations'] = [self.operation(op)]
                self.job['pendingOperations'][0]['tool'] = 'generate_images' if terminal == 'error' else 'create_node'
                self.fail_writes = 1
                with self.assertRaises(OSError):
                    await self.report(op, success=terminal != 'error')
                self.saved = None
                await self.report(op, success=terminal != 'error')
                self.assertIsNotNone(self.saved)
                self.assertEqual(self.saved['status'], terminal)
        self.assertFalse(self.state.agent_chat_tasks)

    async def test_lost_response_retry_after_round_replacement_is_read_only(self):
        # First response is lost after the real handler commits and schedules.
        await self.report()
        await asyncio.sleep(0)
        self.job['pendingOperations'] = [self.operation('next-round')]
        self.job['status'] = 'waiting_client'
        before = deepcopy(self.job)
        writes = self.state.persist_agent_chat_job.await_count
        requests = self.state.next_agent_request.call_count
        for _ in range(2):
            self.assertEqual(await self.report(), {'ok': True, 'status': 'waiting_client'})
        self.assertEqual(self.job, before)
        self.assertEqual(self.state.persist_agent_chat_job.await_count, writes)
        self.assertEqual(self.state.next_agent_request.call_count, requests)
        self.assertEqual(len(self.started), 1)

    async def test_confirmed_receipt_survives_serialized_job_reload(self):
        await self.report(result={'nested': {'nodes': [1, 2]}})
        self.job['pendingOperations'] = [self.operation('next-round')]
        self.job['pendingOperations'][0]['status'] = 'pending'
        self.job['pendingOperations'][0].pop('executionId')
        self.job['status'] = 'waiting_client'
        # Production snapshot + JSON round trip; no in-process receipt cache.
        await self.state.persist_agent_chat_job('job')
        self.job = json.loads(json.dumps(_snapshot_job(self.saved)))
        before = deepcopy(self.job)
        writes = self.state.persist_agent_chat_job.await_count
        self.assertTrue((await self.report(result={'nested': {'nodes': [1, 2]}}))['ok'])
        self.assertEqual(self.job, before)
        self.assertEqual(self.state.persist_agent_chat_job.await_count, writes)

    async def test_cross_round_conflicts_and_foreign_identity_are_rejected(self):
        await self.report()
        self.job['pendingOperations'] = [self.operation('next-round')]
        self.job['status'] = 'waiting_client'
        before = deepcopy(self.job)
        writes = self.state.persist_agent_chat_job.await_count
        for kwargs in ({'success': False}, {'result': {'nodeId': 'different'}},
                       {'execution_id': 'forged'}, {'op': 'unknown'}, {'job_id': 'other-job'}):
            await self.assert_conflict(**kwargs)
        with self.assertRaises(HTTPException) as caught:
            await self.report(project='other-project')
        self.assertEqual(caught.exception.status_code, 404)
        self.assertEqual(self.job, before)
        self.assertEqual(self.state.persist_agent_chat_job.await_count, writes)

    async def test_cancelled_persist_does_not_leave_false_confirmation(self):
        persist = self.state.persist_agent_chat_job.side_effect
        self.state.persist_agent_chat_job.side_effect = asyncio.CancelledError
        with self.assertRaises(asyncio.CancelledError):
            await self.report()
        self.assertFalse(self.state.agent_chat_tasks)
        self.state.persist_agent_chat_job.side_effect = persist
        await self.report()
        await asyncio.sleep(0)
        self.assertIsNotNone(self.saved)
        self.assertEqual(len(self.started), 1)
        self.assertEqual(len(self.saved['toolHistory']), 1)

    async def test_existing_confirmation_does_not_hide_later_failed_write(self):
        self.job['pendingOperations'].append(self.operation('second'))
        await self.report()
        self.fail_writes = 2
        for _ in range(2):
            with self.assertRaisesRegex(OSError, 'offline disk failure'):
                await self.report('second')
        self.assertFalse(self.state.agent_chat_tasks)
        await self.report('second')
        await asyncio.sleep(0)
        self.assertEqual(len(self.started), 1)
        self.assertEqual(len(self.saved['toolHistory']), 2)
        self.assertEqual(len(self.saved['events']), 2)
        before = deepcopy(self.job)
        writes = self.state.persist_agent_chat_job.await_count
        await self.report('second')
        self.assertEqual(self.job, before)
        self.assertEqual(self.state.persist_agent_chat_job.await_count, writes)

    def test_confirmed_receipts_stay_internal_in_public_job(self):
        runtime = SimpleNamespace(**{name: {} for name in (
            'generation_jobs', 'generation_job_projects', 'generation_job_index',
            'agent_chat_jobs', 'agent_chat_job_projects', 'agent_chat_job_index',
        )})
        service = JobService(None, None, None, runtime, None, None)
        store = service.agent_chat_store
        self.assertIn('confirmedReceipts', store.KNOWN_FIELDS)
        self.assertEqual(store.public({
            'status': 'waiting_client', 'readScope': {'allowedNodeIds': [1]},
            'toolContext': [{'step': 1}], 'currentRequest': {'toolContext': []},
            'contextMeta': {'version': 1},
            'confirmedReceipts': [{'executionHash': 'internal', 'result': {'nodeId': 'node'}}],
        }), {'status': 'waiting_client', 'contextMeta': {'version': 1}})

    async def test_new_receipt_requires_waiting_client_and_executing(self):
        self.job['status'] = 'generating'
        await self.assert_conflict()
        self.job['status'] = 'waiting_client'
        self.job['pendingOperations'][0]['status'] = 'pending'
        await self.assert_conflict()
        self.state.persist_agent_chat_job.assert_not_awaited()

    # ===== 生图失败文案（_image_generation_error）=====
    async def test_image_failure_reason_comes_from_reported_result_error(self):
        self.job['pendingOperations'][0]['tool'] = 'generate_images'
        await self.report(success=False, result={'error': '额度不足'})
        self.assertEqual(self.job['status'], 'error')
        self.assertIn('额度不足', self.job['error'])
        self.assertNotEqual(self.job['error'], '图片生成失败，请手动重试')

    async def test_image_failure_reason_falls_back_when_error_is_unusable(self):
        # 无 error / error 非字符串 / result 为 None / error 为空白串 —— 一律回退固定文案，且不抛异常。
        for label, result in (
            ('missing', {'nodeId': 'node'}),
            ('not_string', {'error': 123}),
            ('none_error', {'error': None}),
            ('blank', {'error': '   '}),
        ):
            with self.subTest(case=label):
                self.job = {
                    'request': {'protocolVersion': 3}, 'projectId': 'project',
                    'status': 'waiting_client', 'step': 1, 'round': 1,
                    'pendingOperations': [self.operation('op')], 'events': [], 'toolHistory': [],
                }
                self.job['pendingOperations'][0]['tool'] = 'generate_images'
                await self.report(success=False, result=result)
                self.assertEqual(self.job['status'], 'error')
                self.assertEqual(self.job['error'], '图片生成失败，请手动重试')
        # result 整个为 None（非 dict）时也必须回退而不是抛异常。
        self.assertEqual(
            _image_generation_error(SimpleNamespace(result=None)),
            '图片生成失败，请手动重试',
        )
        self.assertEqual(
            _image_generation_error(SimpleNamespace(result='not-a-dict')),
            '图片生成失败，请手动重试',
        )

    async def test_image_failure_reason_is_masked_and_bounded(self):
        self.job['pendingOperations'][0]['tool'] = 'generate_images'
        await self.report(success=False, result={
            'error': "url='https://user:pass@host' " + 'x' * 5000,
        })
        self.assertNotIn('user:pass', self.job['error'])
        self.assertIn('***', self.job['error'])
        self.assertLessEqual(len(self.job['error']), 1000)

    async def test_non_image_tool_failure_never_enters_image_error_branch(self):
        self.job['pendingOperations'][0]['tool'] = 'update_node'
        await self.report(success=False, result={'error': '节点不存在'})
        # 改动前后的行为必须一致：不进生图失败分支，job 不被置为 error。
        self.assertNotEqual(self.job['status'], 'error')
        self.assertNotEqual(self.job.get('error'), '图片生成失败，请手动重试')
        self.assertNotIn('节点不存在', str(self.job.get('error', '')))


if __name__ == '__main__':
    unittest.main()
