"""Tests for storing and importing/exporting skills, inspiration favorites, and prompt templates in data_dir."""
import io
import json
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from fastapi.testclient import TestClient

from main import create_application
from services.agent_skills import AgentSkills
from utils.config import AppConfig

PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01"
    b"\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82"
)


def make_skill_md(name: str, description: str = "Skill desc", body: str = "Do work.") -> bytes:
    return f"---\nname: {name}\ndescription: {description}\n---\n{body}\n".encode("utf-8")


class LibraryStorageBackupTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def build_app(self, data_dir: Path, app_config_dir: Path | None = None):
        config = AppConfig.load(custom_data_dir=data_dir)
        if app_config_dir is not None:
            config.app_config_dir = app_config_dir
            config.location_file = app_config_dir / "data-location.json"
        application = create_application(config)
        def cleanup_logs():
            import logging
            root_logger = logging.getLogger()
            for handler in application.log_handlers:
                root_logger.removeHandler(handler)
                handler.close()
        self.addCleanup(cleanup_logs)
        return application

    def client(self, application):
        return TestClient(application.app, base_url="http://127.0.0.1")

    def test_legacy_skills_migrate_into_data_dir_without_overwriting(self):
        legacy_cfg = self.root / "legacy-app-config"
        data_dir = self.root / "data-dir"
        (legacy_cfg / "skills" / "poster" / "references").mkdir(parents=True)
        (legacy_cfg / "skills" / "poster" / "SKILL.md").write_bytes(make_skill_md("Poster", "Old poster"))
        (legacy_cfg / "skills" / "poster" / "references" / "guide.md").write_text("ref-content", encoding="utf-8")
        (legacy_cfg / "skills" / "shared").mkdir(parents=True)
        (legacy_cfg / "skills" / "shared" / "SKILL.md").write_bytes(make_skill_md("Legacy Shared"))

        # Existing skill in data_dir must not be overwritten.
        (data_dir / "skills" / "shared").mkdir(parents=True)
        (data_dir / "skills" / "shared" / "SKILL.md").write_bytes(make_skill_md("New Shared"))

        config = AppConfig.load(custom_data_dir=data_dir)
        config.app_config_dir = legacy_cfg
        skills = AgentSkills(config)
        migrated = skills.migrate_legacy_skills()
        self.assertEqual(migrated, 1)

        listed = {item["id"]: item["name"] for item in skills.list_skills()["skills"]}
        self.assertEqual(listed, {"poster": "Poster", "shared": "New Shared"})
        self.assertEqual(
            (data_dir / "skills" / "poster" / "references" / "guide.md").read_text(encoding="utf-8"),
            "ref-content",
        )

    def test_inspiration_preferences_persist_in_data_dir(self):
        data_dir = self.root / "prefs-data"
        application = self.build_app(data_dir, self.root / "prefs-cfg")
        with self.client(application) as client:
            initial = client.get("/api/inspiration/preferences")
            self.assertEqual(initial.status_code, 200)
            self.assertEqual(initial.json(), {"exists": False, "favorites": {"builtin": [], "skills": []}, "sources": []})

            payload = {
                "favorites": {"builtin": ["gaoding:123"], "skills": ["poster"]},
                "sources": [{"id": "gaoding", "name": "稿定灵感", "enabled": True}],
            }
            saved = client.put("/api/inspiration/preferences", json=payload)
            self.assertEqual(saved.status_code, 200)
            self.assertTrue((data_dir / "inspiration-preferences.json").is_file())

            reloaded = client.get("/api/inspiration/preferences")
            self.assertEqual(reloaded.status_code, 200)
            self.assertEqual(reloaded.json(), {"exists": True, **payload})

    def test_export_and_import_library_only_without_password(self):
        src_dir = self.root / "src-data"
        dst_dir = self.root / "dst-data"
        src_app = self.build_app(src_dir, self.root / "src-cfg")
        dst_app = self.build_app(dst_dir, self.root / "dst-cfg")

        # Populate skills, inspiration preferences, and prompt templates + asset in src_dir.
        (src_dir / "skills" / "brand" / "notes").mkdir(parents=True)
        (src_dir / "skills" / "brand" / "SKILL.md").write_bytes(make_skill_md("Brand", "Brand skill"))
        (src_dir / "skills" / "brand" / "notes" / "tips.txt").write_text("keep-clean", encoding="utf-8")

        templates_payload = {
            "version": 1,
            "groups": [{"id": "default", "name": "默认分组"}],
            "templates": [{
                "id": "tpl-1",
                "name": "水彩插画",
                "groupId": "default",
                "content": "watercolor illustration",
                "image": "/api/templates/assets/sample.png",
                "updatedAt": 1700000000,
                "favorite": True,
                "source": "user",
            }],
            "nextTemplateId": 101,
            "nextGroupId": 100,
        }
        (src_dir / "templates" / "assets").mkdir(parents=True)
        (src_dir / "templates" / "assets" / "sample.png").write_bytes(PNG_1X1)
        (src_dir / "templates" / "prompt-templates.json").write_text(
            json.dumps(templates_payload, ensure_ascii=False), encoding="utf-8",
        )
        prefs_payload = {
            "favorites": {"builtin": ["item-1"], "skills": ["brand"]},
            "sources": [{"id": "gaoding", "name": "稿定", "enabled": False}],
        }
        (src_dir / "inspiration-preferences.json").write_text(
            json.dumps(prefs_payload, ensure_ascii=False), encoding="utf-8",
        )

        exported_zip = self.root / "library-only.zip"
        with self.client(src_app) as client:
            with patch("tkinter.Tk"), patch("tkinter.filedialog.asksaveasfilename", return_value=str(exported_zip)):
                response = client.post(
                    "/api/storage/export",
                    params={"includeConfig": "false", "includeProject": "false", "includeLibrary": "true"},
                )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertTrue(response.json()["success"])

        with zipfile.ZipFile(exported_zip) as archive:
            names = set(archive.namelist())
            self.assertIn("zhenhui-canvas-backup/templates/prompt-templates.json", names)
            self.assertIn("zhenhui-canvas-backup/templates/assets/sample.png", names)
            self.assertIn("zhenhui-canvas-backup/inspiration-preferences.json", names)
            self.assertIn("zhenhui-canvas-backup/skills/brand/SKILL.md", names)
            self.assertIn("zhenhui-canvas-backup/skills/brand/notes/tips.txt", names)
            self.assertNotIn("zhenhui-canvas-backup/projects.json", names)
            self.assertNotIn("zhenhui-canvas-backup/settings.enc", names)

        # Import into destination data dir with default all-checked params (config/project absent in zip, library present).
        with self.client(dst_app) as client:
            response = client.post(
                "/api/storage/import",
                params={"includeConfig": "true", "includeProject": "true", "includeLibrary": "true"},
                headers={"Content-Type": "application/zip"},
                content=exported_zip.read_bytes(),
            )
            self.assertEqual(response.status_code, 200, response.text)
            body = response.json()
            self.assertTrue(body["imported"].get("library"))
            self.assertNotIn("config", body["imported"])
            self.assertNotIn("project", body["imported"])
            self.assertEqual(body["inspiration"], prefs_payload)

            skills_res = client.get("/api/agent/skills")
            self.assertEqual(skills_res.status_code, 200)
            self.assertEqual([s["id"] for s in skills_res.json()["skills"]], ["brand"])
            self.assertEqual(
                (dst_dir / "skills" / "brand" / "notes" / "tips.txt").read_text(encoding="utf-8"),
                "keep-clean",
            )
            self.assertEqual(client.get("/api/prompt-templates").json()["templates"][0]["name"], "水彩插画")
            self.assertTrue((dst_dir / "templates" / "assets" / "sample.png").is_file())
            self.assertEqual(client.get("/api/inspiration/preferences").json(), {"exists": True, **prefs_payload})

    def test_invalid_skill_in_zip_is_rejected_without_touching_existing_library(self):
        data_dir = self.root / "reject-data"
        (data_dir / "skills" / "keep").mkdir(parents=True)
        (data_dir / "skills" / "keep" / "SKILL.md").write_bytes(make_skill_md("Keep"))
        application = self.build_app(data_dir, self.root / "reject-cfg")

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("zhenhui-canvas-backup/manifest.json", json.dumps({"version": 2, "includeLibrary": True}))
            archive.writestr("zhenhui-canvas-backup/skills/broken/notes.txt", "missing SKILL.md")

        with self.client(application) as client:
            response = client.post(
                "/api/storage/import",
                params={"includeConfig": "false", "includeProject": "false", "includeLibrary": "true"},
                headers={"Content-Type": "application/zip"},
                content=buf.getvalue(),
            )
            self.assertEqual(response.status_code, 400)
            self.assertIn("缺少 SKILL.md", response.json()["detail"])
            self.assertTrue((data_dir / "skills" / "keep" / "SKILL.md").is_file())

    def test_legacy_zip_without_skills_preserves_existing_skills(self):
        data_dir = self.root / "legacy-zip-data"
        (data_dir / "skills" / "local-skill").mkdir(parents=True)
        (data_dir / "skills" / "local-skill" / "SKILL.md").write_bytes(make_skill_md("Local"))
        application = self.build_app(data_dir, self.root / "legacy-zip-cfg")

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as archive:
            archive.writestr("zhenhui-canvas-backup/manifest.json", json.dumps({"version": 2, "includeProject": True}))
            archive.writestr("zhenhui-canvas-backup/templates/prompt-templates.json", json.dumps({
                "version": 1, "groups": [{"id": "default", "name": "默认"}], "templates": [], "nextTemplateId": 100, "nextGroupId": 100,
            }))

        with self.client(application) as client:
            response = client.post(
                "/api/storage/import",
                params={"includeConfig": "false", "includeProject": "false", "includeLibrary": "true"},
                headers={"Content-Type": "application/zip"},
                content=buf.getvalue(),
            )
            self.assertEqual(response.status_code, 200, response.text)
            self.assertTrue((data_dir / "skills" / "local-skill" / "SKILL.md").is_file())


if __name__ == "__main__":
    unittest.main()
