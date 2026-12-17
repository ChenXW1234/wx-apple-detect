# 行情数据说明（用户提供 Excel 数据）

## 数据来源

- 文件：`2026全国各城市批发市场苹果价格信息.xlsx`（用户 2026-12-16 提供；另有一份仅 10,000 行的 CSV，现已不作为主数据源）。
- 项目内存放：`server/data/market/apple_prices.xlsx`（原件副本）、`server/data/market/apple_prices_xlsx.csv`（UTF-8 转换结果，后端无需 openpyxl 即可读取）。
- 转换脚本：`server/scripts/import_market_xlsx.py`（需要 openpyxl；运行后用生成 CSV 覆盖即可热更新数据，后端进程重启或用环境变量 `MARKET_CSV_PATH` 指向新文件）。
- 数据表字段：平均价格、最低价格、最高价格、水果种类、品种、市场表、修改日期、市场名称等。

## 真实数据事实（必须如实告知用户）

- 有效记录 **23,248** 行、**113** 个批发市场、**29** 个归一后的苹果种类（原始 30 个，“嘎拉”并入“嘎啦”）。
- 记录日期：**2026-01-01 至 2026-12-31（源表；后端过滤未来日期后最新 2026-12-17）**。文件名含 2026，但表内没有 2026 年的记录；2023 年只有 2 个市场（青岛城阳、北京京丰岳各庄）有数据，其余大多停在 2020–2022 年。**这不是 2026 年实时行情**。
- 价格口径：**批发市场平均价，单位 元/公斤**（页面同时给出按 1 公斤=2 斤折算的“约 X 元/斤”，并标注“批发价≈”）；**不是产地收购价**。页面与接口 warnings 均明示。
- 原始 CSV 中无省/市列：由市场名称用保守词表推断（北京/青岛/济南/太原/张家口/…；如“河南万邦”仅推 province=河南省、city 留空）；不确定时留空，不编造。

## 接口

- `GET /api/market/meta`：数据集元信息、18 个产区映射、可用苹果种类（名称/行数/市场数/最新日期）。
- `GET /api/market/quotes?region=&variety=&city=&province=&address=&limit=`：
  - 定位优先级：实际位置 `city/address` 中的城市 > 产区/默认城市 > 省 > 全国；
  - 市场匹配：同城优先（score 2）→ 同省（1）→ 全国（0），同级按最新记录日期倒序；
  - 返回 `selected`（真实市场、最新均价/最低/最高/日期/单位、上一记录与涨跌、历史 30 条）与 `markets`（附近市场列表）；
  - 品种支持 config key（fuji/gala/qinguan/huaniu）或 CSV 品种名；无记录品种返回 `supported:false` + 可选品种，不伪造。
- 无预测、无模拟行情；网络/文件异常返回 `ok:false + reason`，业务空数据 `ok:true + selected:null + reason`。

## 实测样例（8788）

- `region=yiyuan&variety=fuji&city=济南市&address=山东省济南市…` → match=city，济南堤口果品批发市场，2022-01-21，3.00 元/公斤（min 2.00 / max 5.00），history 30。
- `region=yantai&variety=fuji` → match=province（烟台在所给数据中无市场 → 取山东省最新），青岛城阳蔬菜水产品批发市场，2023-07-05，10.60 元/公斤。
- `region=yantai&variety=维纳斯黄金` → supported:false，提示可换选富士、花牛、金帅…。
- 页面定位逻辑：未设置位置/GPS 无地址 → 不硬套参考苹果县，显示全国最新并提示；浏览 18 产区仅本页参考，不改统一位置；真实品种下拉来自 meta 的 available_varieties。
