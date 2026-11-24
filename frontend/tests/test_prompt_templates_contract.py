"""Offline PromptTemplate schema and service compatibility tests."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'backend'))
from pydantic import ValidationError
from models.schemas import PromptTemplatesPayloadModel
from services.templates import TemplateService


class PromptTemplatesContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.config = SimpleNamespace(
            data_dir=base,
            templates_dir=base / 'templates',
            prompt_templates_file=base / 'templates' / 'prompt-templates.json',
            asset_dir=base / 'assets',
            template_asset_dir=base / 'templates' / 'assets',
        )
        self.index = SimpleNamespace(_read_index=lambda: {'activeProjectId': '', 'projects': []})
        self.service = TemplateService(self.config, self.index)

    def test_schema_accepts_favorite_and_source_and_forbids_unknown_fields(self):
        payload = PromptTemplatesPayloadModel.model_validate({
            'version': 1,
            'groups': [{'id': 'group-default', 'name': '默认', 'isDefault': True, 'order': 0}],
            'templates': [
                {'id': 'template-100', 'name': '旧格式', 'groupId': 'group-default', 'content': '测试内容'},
                {
                    'id': 'template-101',
                    'name': '新格式',
                    'groupId': 'group-default',
                    'content': '带来源',
                    'favorite': True,
                    'source': 'official',
                },
            ],
        })
        dumped = payload.model_dump()
        self.assertEqual(dumped['templates'][0]['favorite'], False)
        self.assertEqual(dumped['templates'][0]['source'], '')
        self.assertEqual(dumped['templates'][1]['favorite'], True)
        self.assertEqual(dumped['templates'][1]['source'], 'official')

        with self.assertRaises(ValidationError):
            PromptTemplatesPayloadModel.model_validate({
                'version': 1,
                'groups': [],
                'templates': [{
                    'id': 'template-102',
                    'name': '非法字段',
                    'groupId': 'group-default',
                    'content': '测试',
                    'unexpectedField': 1,
                }],
            })

    def test_service_normalizes_legacy_templates_and_roundtrips_new_fields(self):
        self.config.templates_dir.mkdir(parents=True, exist_ok=True)
        self.config.prompt_templates_file.write_text(json.dumps({
            'version': 1,
            'groups': [{'id': 'group-default', 'name': '默认', 'isDefault': True, 'order': 0}],
            'templates': [{
                'id': 'template-100',
                'name': '旧模板',
                'groupId': 'group-default',
                'content': '旧内容',
                'image': '',
                'updatedAt': 100,
            }],
        }, ensure_ascii=False), encoding='utf-8')

        loaded = self.service._read_prompt_templates()
        self.assertEqual(loaded['templates'][0]['favorite'], False)
        self.assertEqual(loaded['templates'][0]['source'], '')

        validated = PromptTemplatesPayloadModel.model_validate({
            **loaded,
            'templates': [{**loaded['templates'][0], 'favorite': True, 'source': 'custom'}],
        }).model_dump()
        self.service._write_prompt_templates(validated)

        reloaded = self.service._read_prompt_templates()
        self.assertEqual(reloaded['templates'][0]['favorite'], True)
        self.assertEqual(reloaded['templates'][0]['source'], 'custom')
