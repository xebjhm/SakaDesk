"""Extended tests for blogs API endpoints beyond basic coverage."""

import io
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from fastapi.testclient import TestClient
from structlog.testing import capture_logs

from backend.main import app
from backend.security_headers import SANDBOX_CSP

client = TestClient(app)


class TestGetRecentPosts:
    """Tests for GET /api/blogs/recent."""

    def test_recent_missing_service(self):
        """Missing service returns 422."""
        response = client.get("/api/blogs/recent")
        assert response.status_code == 422

    def test_recent_invalid_service(self):
        """Invalid service returns 400."""
        response = client.get("/api/blogs/recent?service=invalid_service")
        assert response.status_code == 400

    @patch("backend.api.blogs.blog_service")
    def test_recent_success(self, mock_svc):
        """Returns recent posts."""
        mock_svc.get_recent_posts = AsyncMock(
            return_value=[
                {
                    "id": "post1",
                    "title": "Test Blog",
                    "published_at": "2025-01-01T00:00:00Z",
                    "url": "https://example.com/blog/1",
                    "thumbnail": None,
                    "member_id": "100",
                    "member_name": "Test Member",
                }
            ]
        )
        response = client.get("/api/blogs/recent?service=hinatazaka46&limit=10")
        assert response.status_code == 200
        data = response.json()
        assert data["service"] == "hinatazaka46"
        assert len(data["posts"]) == 1
        assert data["posts"][0]["id"] == "post1"

    @patch("backend.api.blogs.blog_service")
    def test_recent_with_member_ids(self, mock_svc):
        """Filters by comma-separated member IDs."""
        mock_svc.get_recent_posts = AsyncMock(return_value=[])
        response = client.get("/api/blogs/recent?service=hinatazaka46&member_ids=1,2,3")
        assert response.status_code == 200
        call_args = mock_svc.get_recent_posts.call_args
        assert call_args[0][2] == ["1", "2", "3"]  # member_id_list

    @patch("backend.api.blogs.blog_service")
    def test_recent_internal_error(self, mock_svc):
        """Returns 500 on internal error."""
        mock_svc.get_recent_posts = AsyncMock(side_effect=RuntimeError("db error"))
        response = client.get("/api/blogs/recent?service=hinatazaka46")
        assert response.status_code == 500


class TestGetBlogMembers:
    """Tests for GET /api/blogs/members."""

    @patch("backend.api.blogs.blog_service")
    def test_blog_members_success(self, mock_svc):
        """Returns member list."""
        mock_svc.get_blog_members = AsyncMock(
            return_value={
                "100": "Member A",
                "101": "Member B",
            }
        )
        response = client.get("/api/blogs/members?service=hinatazaka46")
        assert response.status_code == 200
        data = response.json()
        assert data["service"] == "hinatazaka46"
        assert len(data["members"]) == 2

    @patch("backend.api.blogs.blog_service")
    def test_blog_members_error(self, mock_svc):
        """Returns 500 on error."""
        mock_svc.get_blog_members = AsyncMock(side_effect=RuntimeError("fail"))
        response = client.get("/api/blogs/members?service=hinatazaka46")
        assert response.status_code == 500


class TestGetMembersWithThumbnails:
    """Tests for GET /api/blogs/members-with-thumbnails."""

    def test_members_thumbnails_missing_service(self):
        """Missing service returns 422."""
        response = client.get("/api/blogs/members-with-thumbnails")
        assert response.status_code == 422

    def test_members_thumbnails_invalid_service(self):
        """Invalid service returns 400."""
        response = client.get("/api/blogs/members-with-thumbnails?service=bad_svc")
        assert response.status_code == 400

    @patch("backend.api.blogs.blog_service")
    def test_members_thumbnails_success(self, mock_svc):
        """Returns members with thumbnail paths."""
        mock_svc.get_members_with_thumbnails = AsyncMock(
            return_value=[
                {"id": "100", "name": "Member A", "thumbnail": "/path/to/thumb.jpg"},
            ]
        )
        response = client.get("/api/blogs/members-with-thumbnails?service=hinatazaka46")
        assert response.status_code == 200
        data = response.json()
        assert len(data["members"]) == 1
        assert data["members"][0]["thumbnail"] == "/path/to/thumb.jpg"

    @patch("backend.api.blogs.blog_service")
    def test_members_thumbnails_error(self, mock_svc):
        """Returns 500 on error."""
        mock_svc.get_members_with_thumbnails = AsyncMock(
            side_effect=RuntimeError("fail")
        )
        response = client.get("/api/blogs/members-with-thumbnails?service=hinatazaka46")
        assert response.status_code == 500


class TestGetMemberThumbnail:
    """Tests for GET /api/blogs/member-thumbnail/{service}/{member_id}."""

    def test_thumbnail_invalid_service(self):
        """Invalid service returns 400."""
        response = client.get("/api/blogs/member-thumbnail/invalid_service/100")
        assert response.status_code == 400

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_not_found(self, mock_svc):
        """Returns 404 when thumbnail does not exist."""
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=None)
        response = client.get("/api/blogs/member-thumbnail/hinatazaka46/100")
        assert response.status_code == 404

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_success(self, mock_svc, tmp_path):
        """Serves thumbnail file."""
        thumb = tmp_path / "thumb.jpg"
        thumb.write_bytes(b"\xff\xd8\xff\xe0")  # JPEG header
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=thumb)
        response = client.get("/api/blogs/member-thumbnail/hinatazaka46/100")
        assert response.status_code == 200
        assert "image/jpeg" in response.headers.get("content-type", "")

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_png(self, mock_svc, tmp_path):
        """Serves PNG thumbnail with correct media type."""
        thumb = tmp_path / "thumb.png"
        thumb.write_bytes(b"\x89PNG")
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=thumb)
        response = client.get("/api/blogs/member-thumbnail/hinatazaka46/100")
        assert response.status_code == 200
        assert "image/png" in response.headers.get("content-type", "")

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_resized(self, mock_svc, tmp_path, monkeypatch):
        """w serves a cached square WebP cropped from the top."""
        from PIL import Image

        from backend.services import avatar_resize

        monkeypatch.setattr(avatar_resize, "cache_dir", lambda: tmp_path / "cache")
        thumb = tmp_path / "thumb.jpg"
        img = Image.new("RGB", (400, 600), (255, 0, 0))
        img.paste((0, 0, 255), (0, 300, 400, 600))  # bottom half blue
        img.save(thumb)
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=thumb)
        response = client.get("/api/blogs/member-thumbnail/hinatazaka46/100?w=64")
        assert response.status_code == 200
        assert "image/webp" in response.headers["content-type"]
        out = Image.open(io.BytesIO(response.content))
        assert out.size == (64, 64)
        # top crop = rows 0-400: red down to row 300 (y=48); a centred crop
        # (rows 100-500) would already be blue at y=40
        rgb = out.convert("RGB")
        assert rgb.getpixel((32, 40))[0] > 200
        assert rgb.getpixel((32, 60))[2] > 200

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_resized_small_source_unchanged(self, mock_svc, tmp_path):
        """A source not larger than w is served as-is."""
        from PIL import Image

        thumb = tmp_path / "thumb.png"
        Image.new("RGB", (32, 32)).save(thumb)
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=thumb)
        response = client.get("/api/blogs/member-thumbnail/hinatazaka46/100?w=64")
        assert response.status_code == 200
        assert "image/png" in response.headers["content-type"]

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_cache_control_same_resized_or_not(
        self, mock_svc, tmp_path, monkeypatch
    ):
        """Resized and as-archived thumbnails send the same Cache-Control."""
        from PIL import Image

        from backend.services import avatar_resize

        monkeypatch.setattr(avatar_resize, "cache_dir", lambda: tmp_path / "cache")
        thumb = tmp_path / "thumb.jpg"
        Image.new("RGB", (400, 600), (255, 0, 0)).save(thumb)
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=thumb)
        url = "/api/blogs/member-thumbnail/hinatazaka46/100"
        resized = client.get(f"{url}?w=64")
        original = client.get(url)
        assert "image/webp" in resized.headers["content-type"]
        assert "image/jpeg" in original.headers["content-type"]
        assert resized.headers["cache-control"] == "public, max-age=86400"
        assert original.headers["cache-control"] == resized.headers["cache-control"]

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_bad_width(self, mock_svc):
        """A width outside the allow-list is rejected."""
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=None)
        response = client.get("/api/blogs/member-thumbnail/hinatazaka46/100?w=65")
        assert response.status_code == 400

    def test_thumbnail_resized_invalid_service(self):
        """Service validation still applies with w."""
        response = client.get("/api/blogs/member-thumbnail/invalid_service/100?w=64")
        assert response.status_code == 400

    @patch("backend.api.blogs.blog_service")
    def test_thumbnail_resized_missing(self, mock_svc):
        """A missing thumbnail is still 404 with w."""
        mock_svc.get_member_thumbnail_path = MagicMock(return_value=None)
        response = client.get("/api/blogs/member-thumbnail/hinatazaka46/100?w=64")
        assert response.status_code == 404


class TestGetBlogList:
    """Tests for GET /api/blogs/list."""

    def test_blog_list_missing_params(self):
        """Missing parameters returns 422."""
        response = client.get("/api/blogs/list")
        assert response.status_code == 422

    @patch("backend.api.blogs.blog_service")
    def test_blog_list_success(self, mock_svc):
        """Returns blog list for a member."""
        mock_svc.get_blog_list = AsyncMock(
            return_value={
                "member_id": "100",
                "member_name": "Test",
                "blogs": [
                    {
                        "id": "b1",
                        "title": "Blog 1",
                        "published_at": "2025-01-01",
                        "url": "u1",
                        "cached": True,
                    },
                ],
            }
        )
        response = client.get("/api/blogs/list?service=hinatazaka46&member_id=100")
        assert response.status_code == 200
        data = response.json()
        assert len(data["blogs"]) == 1

    @patch("backend.api.blogs.blog_service")
    def test_blog_list_error(self, mock_svc):
        """Returns 500 on error."""
        mock_svc.get_blog_list = AsyncMock(side_effect=RuntimeError("fail"))
        response = client.get("/api/blogs/list?service=hinatazaka46&member_id=100")
        assert response.status_code == 500


class TestGetBlogContent:
    """Tests for GET /api/blogs/content."""

    def test_blog_content_missing_params(self):
        """Missing parameters returns 422."""
        response = client.get("/api/blogs/content")
        assert response.status_code == 422

    @patch("backend.api.blogs.blog_service")
    def test_blog_content_success(self, mock_svc):
        """Returns blog content."""
        mock_svc.get_blog_content = AsyncMock(
            return_value={
                "meta": {
                    "id": "b1",
                    "member_name": "Member",
                    "title": "Title",
                    "published_at": "2025-01-01",
                    "url": "https://example.com",
                },
                "content": {"html": "<p>Hello</p>"},
                "images": [],
            }
        )
        response = client.get("/api/blogs/content?service=hinatazaka46&blog_id=b1")
        assert response.status_code == 200
        data = response.json()
        assert data["content"]["html"] == "<p>Hello</p>"

    @patch("backend.api.blogs.blog_service")
    def test_blog_content_html_is_sanitized(self, mock_svc):
        """SD-BE-SEC-01: member-authored blog HTML is sanitized server-side
        (defense-in-depth behind the frontend DOMPurify) — script tags, inline
        event handlers, and javascript: URLs are stripped, while normal markup
        and the local image-proxy URLs survive."""
        malicious = (
            "<p>hi</p>"
            "<script>alert(1)</script>"
            '<img src="/api/blogs/image?service=x&blog_id=b1&filename=img_0.jpg" '
            'onerror="steal()">'
            '<a href="javascript:evil()">x</a>'
            '<a href="https://hinatazaka46.com/safe">ok</a>'
        )
        mock_svc.get_blog_content = AsyncMock(
            return_value={
                "meta": {
                    "id": "b1",
                    "member_name": "Member",
                    "title": "Title",
                    "published_at": "2025-01-01",
                    "url": "https://example.com",
                },
                "content": {"html": malicious},
                "images": [],
            }
        )
        response = client.get("/api/blogs/content?service=hinatazaka46&blog_id=b1")
        assert response.status_code == 200
        html = response.json()["content"]["html"]
        # Dangerous vectors are gone ...
        assert "<script" not in html.lower()
        assert "alert(1)" not in html
        assert "onerror" not in html.lower()
        assert "javascript:" not in html.lower()
        # ... but legitimate content and the cached image URL survive. The
        # ampersands are entity-encoded (&amp;) — correct HTML attribute
        # encoding that the browser decodes back on parse.
        assert "<p>hi</p>" in html
        assert "/api/blogs/image?service=x" in html
        assert "blog_id=b1" in html
        assert "filename=img_0.jpg" in html
        assert "https://hinatazaka46.com/safe" in html

    @patch("backend.api.blogs.blog_service")
    def test_blog_content_not_found(self, mock_svc):
        """Returns 404 when blog is not found."""
        mock_svc.get_blog_content = AsyncMock(side_effect=ValueError("Blog not found"))
        response = client.get("/api/blogs/content?service=hinatazaka46&blog_id=missing")
        assert response.status_code == 404

    @patch("backend.api.blogs.blog_service")
    def test_blog_content_invalid_service(self, mock_svc):
        """Returns 400 for invalid service in content lookup."""
        mock_svc.get_blog_content = AsyncMock(
            side_effect=ValueError("Invalid service: bad_svc")
        )
        response = client.get("/api/blogs/content?service=hinatazaka46&blog_id=b1")
        assert response.status_code == 400


class TestCacheStats:
    """Tests for GET /api/blogs/cache-stats."""

    def test_cache_stats_missing_service(self):
        """Missing service returns 422."""
        response = client.get("/api/blogs/cache-stats")
        assert response.status_code == 422

    def test_cache_stats_invalid_service(self):
        """Invalid service returns 400."""
        response = client.get("/api/blogs/cache-stats?service=invalid_service")
        assert response.status_code == 400

    @patch("backend.api.blogs.blog_service")
    def test_cache_stats_success(self, mock_svc):
        """Returns cache statistics."""
        mock_svc.get_cache_stats = AsyncMock(
            return_value={
                "total_blogs": 100,
                "cached_blogs": 50,
                "removed_count": 5,
            }
        )
        response = client.get("/api/blogs/cache-stats?service=hinatazaka46")
        assert response.status_code == 200
        data = response.json()
        assert data["total_blogs"] == 100


class TestBlogBackup:
    """Tests for blog backup endpoints."""

    @patch("backend.api.blogs.get_blog_backup_manager")
    def test_backup_status(self, mock_mgr):
        """Returns running backup services."""
        manager = MagicMock()
        manager.running_services.return_value = ["hinatazaka46"]
        mock_mgr.return_value = manager
        response = client.get("/api/blogs/backup/status")
        assert response.status_code == 200
        data = response.json()
        assert data["running"]["hinatazaka46"] is True

    @patch("backend.api.blogs.get_blog_backup_manager")
    def test_backup_start_success(self, mock_mgr):
        """Starts backup for specified services."""
        manager = MagicMock()
        mock_mgr.return_value = manager
        response = client.post(
            "/api/blogs/backup/start?services=hinatazaka46&services=sakurazaka46"
        )
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "started"
        manager.start.assert_called_once_with(
            ["hinatazaka46", "sakurazaka46"], by_user=True
        )

    def test_backup_start_invalid_service(self):
        """Returns 400 for invalid service."""
        response = client.post("/api/blogs/backup/start?services=invalid_service")
        assert response.status_code == 400

    @patch("backend.api.blogs.get_blog_backup_manager")
    def test_backup_stop_specific(self, mock_mgr):
        """Stops backup for specified services."""
        manager = MagicMock()
        mock_mgr.return_value = manager
        response = client.post("/api/blogs/backup/stop?services=hinatazaka46")
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "stopped"

    @patch("backend.api.blogs.get_blog_backup_manager")
    def test_backup_stop_all(self, mock_mgr):
        """Stops all backups when no services specified."""
        manager = MagicMock()
        mock_mgr.return_value = manager
        response = client.post("/api/blogs/backup/stop")
        assert response.status_code == 200
        data = response.json()
        assert "all" in data["services"]


class TestSyncBlogMetadata:
    """Tests for POST /api/blogs/sync."""

    def test_sync_missing_service(self):
        """Missing service returns 422."""
        response = client.post("/api/blogs/sync")
        assert response.status_code == 422

    def test_sync_invalid_service(self):
        """Invalid service returns 400."""
        response = client.post("/api/blogs/sync?service=bad_svc")
        assert response.status_code == 400

    @patch("backend.api.blogs.blog_service")
    def test_sync_success(self, mock_svc):
        """Returns sync stats on success."""
        mock_svc.sync_blog_metadata = AsyncMock(
            return_value={
                "members": {
                    "100": {"name": "A", "blogs": [{"id": "1"}, {"id": "2"}]},
                    "101": {"name": "B", "blogs": [{"id": "3"}]},
                },
                "last_sync": "2025-01-01T00:00:00Z",
            }
        )
        response = client.post("/api/blogs/sync?service=hinatazaka46")
        assert response.status_code == 200
        data = response.json()
        assert data["status"] == "ok"
        assert data["total_members"] == 2
        assert data["total_blogs"] == 3

    @patch("backend.api.blogs.blog_service")
    def test_sync_error(self, mock_svc):
        """Returns 500 on error."""
        mock_svc.sync_blog_metadata = AsyncMock(side_effect=RuntimeError("network err"))
        response = client.post("/api/blogs/sync?service=hinatazaka46")
        assert response.status_code == 500


def _make_proxy_stream_client(mock_httpx_cls, *, chunks, headers):
    """Wire a patched httpx.AsyncClient so client.stream(...) yields a response
    whose aiter_bytes() produces ``chunks``. Returns the client instance mock."""

    async def _aiter_bytes():
        for c in chunks:
            yield c

    mock_response = MagicMock()
    mock_response.headers = headers
    # A successful (non-redirect) upstream response; SD-BE-API-15 rejects 3xx.
    mock_response.is_redirect = False
    mock_response.raise_for_status = MagicMock()
    mock_response.aiter_bytes = MagicMock(return_value=_aiter_bytes())

    # client.stream(...) returns an async context manager yielding the response.
    stream_cm = MagicMock()
    stream_cm.__aenter__ = AsyncMock(return_value=mock_response)
    stream_cm.__aexit__ = AsyncMock(return_value=None)

    mock_client_inst = MagicMock()
    mock_client_inst.stream = MagicMock(return_value=stream_cm)
    mock_client_inst.__aenter__ = AsyncMock(return_value=mock_client_inst)
    mock_client_inst.__aexit__ = AsyncMock(return_value=None)
    mock_httpx_cls.return_value = mock_client_inst
    return mock_client_inst


class TestProxyBlogImage:
    """Tests for GET /api/blogs/proxy-image."""

    def test_proxy_image_missing_url(self):
        """Missing URL returns 422."""
        response = client.get("/api/blogs/proxy-image")
        assert response.status_code == 422

    def test_proxy_image_forbidden_domain(self):
        """Disallowed domain returns 403."""
        response = client.get("/api/blogs/proxy-image?url=https://evil.com/img.jpg")
        assert response.status_code == 403

    @patch("httpx.AsyncClient")
    def test_proxy_image_allowed_domain(self, mock_httpx_cls):
        """Allowed domain proxies the image via the streaming client (API-I3)."""
        _make_proxy_stream_client(
            mock_httpx_cls,
            chunks=[b"\xff\xd8\xff\xe0"],
            headers={"content-type": "image/JPEG; charset=binary"},
        )
        response = client.get(
            "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/img.jpg"
        )
        assert response.status_code == 200
        assert response.content == b"\xff\xd8\xff\xe0"
        assert response.headers["content-type"] == "image/jpeg"
        assert response.headers["x-content-type-options"] == "nosniff"
        assert response.headers["content-security-policy"] == SANDBOX_CSP
        assert "content-disposition" not in response.headers

    @patch("httpx.AsyncClient")
    def test_proxy_image_download_is_an_attachment(self, mock_httpx_cls):
        _make_proxy_stream_client(
            mock_httpx_cls, chunks=[b"\x89PNG"], headers={"content-type": "image/png"}
        )
        response = client.get(
            "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/a.png&download=写真.png"
        )
        assert response.status_code == 200
        assert response.headers["content-type"] == "image/png"
        assert response.headers["content-disposition"] == (
            "attachment; filename*=UTF-8''%E5%86%99%E7%9C%9F.png"
        )

    @patch("httpx.AsyncClient")
    def test_proxy_image_download_name_keeps_the_image_extension(self, mock_httpx_cls):
        """A page cannot save a proxied image as evil.exe or into another folder."""
        _make_proxy_stream_client(
            mock_httpx_cls, chunks=[b"\xff\xd8"], headers={"content-type": "image/jpeg"}
        )
        response = client.get(
            "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/a.jpg"
            "&download=..%5C..%5Cevil.exe"
        )
        assert response.status_code == 200
        assert response.headers["content-disposition"] == (
            "attachment; filename*=UTF-8''evil.jpg"
        )

    @patch("httpx.AsyncClient")
    def test_proxy_image_upgrades_an_official_http_link(self, mock_httpx_cls):
        """Old posts link the official CDN over http: the same upgrade as the
        blog backup applies, and the request goes out over https only."""
        inst = _make_proxy_stream_client(
            mock_httpx_cls, chunks=[b"\xff\xd8"], headers={"content-type": "image/jpeg"}
        )
        response = client.get(
            "/api/blogs/proxy-image?url=http://cdn.hinatazaka46.com/a.jpg"
        )
        assert response.status_code == 200
        assert inst.stream.call_args.args[:2] == (
            "GET",
            "https://cdn.hinatazaka46.com/a.jpg",
        )

    @pytest.mark.parametrize(
        "url",
        [
            "http://evil.com/a.jpg",  # not an official host: never upgraded
            "http://cdn.hinatazaka46.com:8080/a.jpg",  # other port
            "http://user:pw@cdn.hinatazaka46.com/a.jpg",  # credentials
            "ftp://cdn.hinatazaka46.com/a.jpg",
        ],
    )
    def test_proxy_image_refuses_what_the_backup_would_refuse(self, url):
        with patch("httpx.AsyncClient") as mock_httpx_cls, capture_logs() as logs:
            response = client.get("/api/blogs/proxy-image", params={"url": url})
        assert response.status_code == 403
        mock_httpx_cls.assert_not_called()
        assert [e["status"] for e in logs if e["event"] == "proxy_image_rejected"] == [
            403
        ]

    def test_proxy_image_refuses_other_ports(self):
        """An allowed host on a port other than 443 is not fetched."""
        for port in ("8443", "80", "0"):
            with patch("httpx.AsyncClient") as mock_httpx_cls, capture_logs() as logs:
                response = client.get(
                    f"/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com:{port}/a.jpg"
                )
            assert response.status_code == 403
            mock_httpx_cls.assert_not_called()
            assert {
                "event": "proxy_image_rejected",
                "reason": "port",
                "status": 403,
                "log_level": "info",
            } in logs

    def test_proxy_image_bad_port_is_400(self):
        response = client.get(
            "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com:99999/a.jpg"
        )
        assert response.status_code == 400

    def test_proxy_image_forbidden_domain_is_logged(self):
        with capture_logs() as logs:
            response = client.get("/api/blogs/proxy-image?url=https://evil.com/a.jpg")
        assert response.status_code == 403
        assert [e["reason"] for e in logs if e["event"] == "proxy_image_rejected"] == [
            "host"
        ]

    def test_proxy_image_malformed_url_is_400(self):
        response = client.get("/api/blogs/proxy-image?url=https://[::1")
        assert response.status_code == 400

    def test_proxy_image_httpx_invalid_url_is_400(self):
        with patch("httpx.AsyncClient") as mock_httpx_cls:
            inst = _make_proxy_stream_client(
                mock_httpx_cls, chunks=[b""], headers={"content-type": "image/jpeg"}
            )
            inst.stream.side_effect = httpx.InvalidURL("bad")
            response = client.get(
                "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/a.jpg"
            )
        assert response.status_code == 400

    @pytest.mark.parametrize(
        "content_type",
        [
            "text/html; charset=utf-8",
            "image/svg+xml",
            "application/xml",
            "",
            "image/x-icon",
        ],
    )
    def test_proxy_image_refuses_non_image_types(self, content_type):
        """Audit 2026-11-13: an upstream HTML/SVG answer must never reach the app origin."""
        with patch("httpx.AsyncClient") as mock_httpx_cls, capture_logs() as logs:
            _make_proxy_stream_client(
                mock_httpx_cls,
                chunks=[b"<script>fetch('/api/settings')</script>"],
                headers={"content-type": content_type},
            )
            response = client.get(
                "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/a.jpg"
            )
        assert response.status_code == 502
        assert b"<script>" not in response.content
        assert {
            "event": "proxy_image_rejected",
            "reason": "content_type",
            "status": 502,
            "log_level": "info",
        } in logs

    def test_proxy_image_upstream_error_hides_the_exception_text(self):
        with patch("httpx.AsyncClient") as mock_httpx_cls, capture_logs() as logs:
            inst = _make_proxy_stream_client(
                mock_httpx_cls, chunks=[b""], headers={"content-type": "image/jpeg"}
            )
            inst.stream.side_effect = httpx.ConnectError(
                "boom https://cdn.hinatazaka46.com"
            )
            response = client.get(
                "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/a.jpg"
            )
        assert response.status_code == 502
        assert response.json()["detail"] == "Failed to fetch image"
        assert {
            "event": "proxy_image_rejected",
            "reason": "upstream",
            "status": 502,
            "error_type": "ConnectError",
            "log_level": "info",
        } in logs
        assert "cdn.hinatazaka46.com" not in repr(logs)

    @patch("httpx.AsyncClient")
    def test_proxy_image_disables_redirects(self, mock_httpx_cls):
        """SSRF (API-I3): the proxy client must NOT follow redirects, else an
        allowlisted host that open-redirects could steer the fetch internally."""
        _make_proxy_stream_client(
            mock_httpx_cls,
            chunks=[b"x"],
            headers={"content-type": "image/jpeg"},
        )
        client.get("/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/img.jpg")
        assert mock_httpx_cls.call_args.kwargs.get("follow_redirects") is False

    @patch("httpx.AsyncClient")
    def test_proxy_image_rejects_oversized_stream(self, mock_httpx_cls):
        """A body exceeding the size cap returns 502 (API-I3 unbounded read)."""
        one_mb = b"\x00" * (1024 * 1024)
        _make_proxy_stream_client(
            mock_httpx_cls,
            chunks=[one_mb] * 11,  # 11 MB > 10 MB cap
            headers={"content-type": "image/jpeg"},
        )
        with capture_logs() as logs:
            response = client.get(
                "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/img.jpg"
            )
        assert response.status_code == 502
        assert "too large" in response.json()["detail"].lower()
        assert {
            "event": "proxy_image_rejected",
            "reason": "too_large",
            "status": 502,
            "log_level": "info",
        } in logs

    @patch("httpx.AsyncClient")
    def test_proxy_image_rejects_a_declared_oversized_body(self, mock_httpx_cls):
        _make_proxy_stream_client(
            mock_httpx_cls,
            chunks=[b"x"],
            headers={
                "content-type": "image/jpeg",
                "content-length": str(11 * 1024 * 1024),
            },
        )
        with capture_logs() as logs:
            response = client.get(
                "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/img.jpg"
            )
        assert response.status_code == 502
        assert {
            "event": "proxy_image_rejected",
            "reason": "too_large",
            "status": 502,
            "log_level": "info",
        } in logs

    @patch("httpx.AsyncClient")
    def test_proxy_image_redirect_is_502(self, mock_httpx_cls):
        """SD-BE-API-15: with redirects disabled (for SSRF), a 3xx from the CDN
        must surface as a 502, not stream through as a 200 with an empty body."""
        inst = _make_proxy_stream_client(
            mock_httpx_cls,
            chunks=[b""],
            headers={"content-type": "text/html", "location": "https://elsewhere"},
        )
        # Mark the mocked upstream response as a redirect.
        inst.stream.return_value.__aenter__.return_value.is_redirect = True

        with capture_logs() as logs:
            response = client.get(
                "/api/blogs/proxy-image?url=https://cdn.hinatazaka46.com/img.jpg"
            )
        assert response.status_code == 502
        assert "redirect" in response.json()["detail"].lower()
        assert {
            "event": "proxy_image_rejected",
            "reason": "redirect",
            "status": 502,
            "log_level": "info",
        } in logs


class TestServeBlogImage:
    """Tests for GET /api/blogs/image."""

    def test_image_missing_params(self):
        """Missing parameters returns 422."""
        response = client.get("/api/blogs/image")
        assert response.status_code == 422

    def test_image_invalid_service(self):
        """Invalid service returns 400."""
        response = client.get(
            "/api/blogs/image?service=bad&blog_id=1&filename=img_1.jpg"
        )
        assert response.status_code == 400

    def test_image_invalid_filename(self):
        """Invalid filename pattern returns 400."""
        response = client.get(
            "/api/blogs/image?service=hinatazaka46&blog_id=1&filename=../../etc/passwd"
        )
        assert response.status_code == 400

    @patch("backend.api.blogs.blog_service")
    def test_image_blog_not_found(self, mock_svc):
        """Returns 404 when blog not in index."""
        mock_svc.load_blog_index = AsyncMock(return_value={"members": {}})
        response = client.get(
            "/api/blogs/image?service=hinatazaka46&blog_id=missing&filename=img_1.jpg"
        )
        assert response.status_code == 404


class TestBlogContentSanitizeOffLoop:
    """report-hardening #52 (audit 2026-11-13): a large blog blocked every request while it parsed."""

    def test_sanitizes_in_a_thread_and_caps_the_html(self):
        from backend.api import blogs as blogs_api

        big = "<p>" + "あ" * (blogs_api.MAX_BLOG_HTML_CHARS + 50) + "</p>"
        content = {
            "meta": {
                "id": "b1",
                "member_name": "m",
                "title": "t",
                "published_at": "2026-11-01T00:00:00+09:00",
                "url": "u",
            },
            "content": {"html": big},
            "images": [],
        }
        calls = []
        real_to_thread = blogs_api.asyncio.to_thread

        async def spy(fn, *args):
            calls.append(fn)
            return await real_to_thread(fn, *args)

        with (
            patch.object(
                blogs_api.blog_service,
                "get_blog_content",
                new=AsyncMock(return_value=content),
            ),
            patch.object(blogs_api.asyncio, "to_thread", new=spy),
            capture_logs() as logs,
        ):
            resp = client.get("/api/blogs/content?service=hinatazaka46&blog_id=b1")
        assert resp.status_code == 200
        assert blogs_api._sanitize_blog_html in calls
        assert len(resp.json()["content"]["html"]) <= blogs_api.MAX_BLOG_HTML_CHARS
        assert {
            "event": "blog_html_truncated",
            "service": "hinatazaka46",
            "log_level": "info",
        } in logs
