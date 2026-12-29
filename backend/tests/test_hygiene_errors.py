"""Small hygiene fixes from the security audit (2026-11-13): report-hardening #77, #32."""

from __future__ import annotations

from backend.services import auth_service, platform


def test_the_dead_credential_helpers_are_gone():
    assert not hasattr(platform, "get_credentials_dir")
    assert not hasattr(platform, "log_platform_info")


def test_the_geo_lookup_uses_https_only():
    assert auth_service._GEO_PROVIDERS
    assert all(url.startswith("https://") for url, _ in auth_service._GEO_PROVIDERS)
