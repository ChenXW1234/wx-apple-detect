from market import live


def test_is_apple_category_and_keyword_filters():
    assert live._is_apple({"prodName": "富士", "prodPcat": "苹果类"})
    assert live._is_apple({"prodName": "花牛", "prodPcat": ""})
    assert live._is_apple({"prodName": "丑苹果", "prodPcat": ""})
    assert not live._is_apple({"prodName": "国产香蕉", "prodPcat": "水果"})
    assert not live._is_apple({"prodName": "红星斑", "prodPcat": "水产"})
    assert not live._is_apple({"prodName": "皇冠梨", "prodPcat": "水果"})


def test_normalise_items_filters_and_sorts_fuji_first():
    rows = [
        {"prodName": "花牛", "prodPcat": "苹果类", "avgPrice": "3.5", "lowPrice": "2.5", "highPrice": "4.5", "unitInfo": "斤", "pubDate": "2026-12-17 00:00:00", "specInfo": ""},
        {"prodName": "国产香蕉", "prodPcat": "水果", "avgPrice": "2.75", "lowPrice": "2.5", "highPrice": "3.0", "unitInfo": "斤", "pubDate": "2026-12-17 00:00:00"},
        {"prodName": "富士", "prodPcat": "苹果类", "avgPrice": "3.25", "lowPrice": "2.5", "highPrice": "4.0", "unitInfo": "斤", "pubDate": "2026-12-17 00:00:00", "specInfo": "纸袋70-84"},
        {"prodName": "富士", "prodPcat": "苹果类", "avgPrice": "2.5", "lowPrice": "2.0", "highPrice": "3.0", "unitInfo": "斤", "pubDate": "2026-12-17 00:00:00", "specInfo": "纸+膜袋"},
        {"prodName": "红星斑", "prodPcat": "水产", "avgPrice": "112.5", "lowPrice": "110", "highPrice": "115", "unitInfo": "斤", "pubDate": "2026-12-17 00:00:00"},
    ]
    items = live._normalise_items(rows, "2026-12-17")
    names = [i["name"] for i in items]
    assert names[0] == "富士" and names[1] == "富士" and names[2] == "花牛"
    assert "国产香蕉" not in names and "红星斑" not in names
    assert items[0]["avg"] == 2.5 and items[0]["unit"] == "元/斤"
    assert items[0]["spec"] == "纸+膜袋" and items[0]["date"] == "2026-12-17"
    assert all(i["low"] <= i["avg"] <= i["high"] for i in items)
