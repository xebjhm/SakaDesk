from backend.services.memories.names import normalize_member_name


def test_normalize_spaces_and_width():
    assert normalize_member_name("空野 ひかり") == "空野ひかり"
    assert normalize_member_name("空野　ひかり") == "空野ひかり"
    assert normalize_member_name("ＳＯＲＡＮＯ") == "SORANO"


def test_normalize_group_suffix():
    assert normalize_member_name("雲井つばさ（日向坂46）") == "雲井つばさ"
    assert normalize_member_name("雲井つばさ(日向坂46)") == "雲井つばさ"
