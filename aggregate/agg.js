// ============================================================
// NIO 充换电指标 · 聚合脚本
// 读取 data/history.json，按 日/周/月/年 聚合，输出 data/dashboard.json
// 供静态看板 (index.html + ECharts) 读取
// ============================================================
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const HIST = path.join(DATA_DIR, 'history.json');
const OUT = path.join(DATA_DIR, 'dashboard.json');

// 指标定义
const METRICS = [
  { key: 'power_swap_charge_device_num_total', label: '蔚来能源充换电站总数', short: '充换电站总数', color: '#E60012', unit: '' },
  { key: 'swap_station_num_for_com', label: '换电站数量', short: '换电站', color: '#1E88E5', unit: '' },
  { key: 'intercity_swap_station_num', label: '高速公路换电站', short: '高速换电站', color: '#43A047', unit: '' },
  { key: 'power_charge_station_device_num_total', label: '蔚来能源充电站数量', short: '充电站', color: '#FB8C00', unit: '' },
  { key: 'power_charge_device_num_total', label: '充电设备总数', short: '充电设备', color: '#8E24AA', unit: '' },
  { key: 'public_charger_num', label: '公共充电桩数', short: '公共充电桩', color: '#00ACC1', unit: '' },
];

// 用于"本月/本年新增换电站"计算的指标 key
const PERIOD_METRIC = 'swap_station_num_for_com';

function isoWeek(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  // 用 UTC 避免时区偏移
  const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function pad(n) { return String(n).padStart(2, '0'); }
function monthKey(dateStr) { return dateStr.slice(0, 7); } // YYYY-MM
function yearKey(dateStr) { return dateStr.slice(0, 4); }  // YYYY

// 对一组记录，取每个指标的最新值（周期末的累计值）
function extractLatest(records) {
  const last = records[records.length - 1];
  const out = { date: last.date };
  for (const m of METRICS) out[m.key] = Number(last[m.key]) || 0;
  return out;
}

// 对记录按维度 key 分组，每组返回 { key, count, latest, delta, lastPrev }
function bucketize(records, keyFn, orderKeyFn) {
  const groups = new Map();
  for (const r of records) {
    const key = keyFn(r.date);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const arr = Array.from(groups.entries()).map(([key, recs]) => {
    recs.sort((a, b) => a.date.localeCompare(b.date));
    const latest = extractLatest(recs);
    const first = recs[0];
    const prevVal = {};
    for (const m of METRICS) prevVal[m.key] = Number(first[m.key]) || 0;
    latest.count = recs.length;
    latest.first_date = first.date;
    return { key, ...latest };
  });
  arr.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  return arr;
}

class SeriesBuilder {
  constructor() {
    this.series = {}; // metricKey -> { label, color, unit, points: [{k, v, label}] }
    for (const m of METRICS) {
      this.series[m.key] = { label: m.label, color: m.color, unit: m.unit, points: [] };
    }
  }
  add(keyLabel, row, metric) {
    const s = this.series[metric.key];
    s.points.push({ x: keyLabel, y: Number(row[metric.key]) || 0, label: keyLabel });
  }
}

function buildDaily(records) {
  const sb = new SeriesBuilder();
  const detail = [];
  for (const r of records) {
    const m = {};
    for (const metric of METRICS) m[metric.key] = Number(r[metric.key]) || 0;
    detail.push({ date: r.date, ...m });
    for (const metric of METRICS) sb.add(r.date, m, metric);
  }
  return { detail, series: sb.series, count: records.length };
}

function buildWeekly(records) {
  const buckets = bucketize(records, isoWeek, k => k);
  const sb = new SeriesBuilder();
  for (const b of buckets) {
    for (const metric of METRICS) sb.add(b.key, b, metric);
  }
  return { buckets, series: sb.series, count: buckets.length };
}

function buildMonthly(records) {
  const buckets = bucketize(records, monthKey, k => k);
  const sb = new SeriesBuilder();
  for (const b of buckets) {
    for (const metric of METRICS) sb.add(b.key, b, metric);
  }
  return { buckets, series: sb.series, count: buckets.length };
}

function buildYearly(records) {
  const buckets = bucketize(records, yearKey, k => k);
  const sb = new SeriesBuilder();
  for (const b of buckets) {
    for (const metric of METRICS) sb.add(b.key, b, metric);
  }
  return { buckets, series: sb.series, count: buckets.length };
}

// 蔚来中国境内换电站年末累计基准（官方口径，用于"本年/每年新增换电站"）
// - 2024-12-31 = 2,995（蔚来官网 2024 年末补能网络公告；全球口径 3,054 含海外，不可混用）
// - 2025-12-31 = 3,676（蔚来 2025 ESG 报告 / 官网 2025 年末补能网络）
// - 2026-12-31 = 4,524（2026 年末口径快照，与蔚来官网一致）
const YEAR_END_SNAPSHOTS = [
  { date: '2024-12-31', value: 2995, source: '蔚来官方（2024 年末中国境内换电站）' },
  { date: '2025-12-31', value: 3676, source: '蔚来官方（2025 年末中国境内换电站）' },
  { date: '2026-12-31', value: 4524, source: '2026-12-31 官方口径快照' },
];

// 计算"每年新增换电站统计表"：
//   每年新增 = 该年 12-31 累计 − 上一年 12-31 累计
//   2025 = 3,676 - 2,995 = 681；2026 = 4,524 - 3,676 = 848
//   若当前年份尚无年末快照，则追加一行"进行中"的动态数据
function computeYearlyNew(latest) {
  const points = [];
  for (let i = 1; i < YEAR_END_SNAPSHOTS.length; i++) {
    const cur = YEAR_END_SNAPSHOTS[i];
    const prev = YEAR_END_SNAPSHOTS[i - 1];
    points.push({
      year: cur.date.slice(0, 4),
      end_date: cur.date,
      end_value: cur.value,
      baseline_date: prev.date,
      baseline_value: prev.value,
      new_count: cur.value - prev.value,
      is_partial: false,
      source: cur.source,
    });
  }
  const last = YEAR_END_SNAPSHOTS[YEAR_END_SNAPSHOTS.length - 1];
  const latestYear = String(latest.date || '').slice(0, 4);
  if (latestYear && latestYear > last.date.slice(0, 4)) {
    const curVal = Number(latest[PERIOD_METRIC]) || 0;
    points.push({
      year: latestYear,
      end_date: latest.date,
      end_value: curVal,
      baseline_date: last.date,
      baseline_value: last.value,
      new_count: Math.max(0, curVal - last.value),
      is_partial: true,
      source: '进行中（当前累计 − 上年末基准）',
    });
  }
  return { points, snapshots: YEAR_END_SNAPSHOTS };
}

// 计算"本月新增"和"本年新增"：
// - 本月新增：当前累计 − 上个月最后一条记录的累计（自然月口径）
// - 本年新增：当前累计 − 上一年 12-31 的官方累计基准（按当前年份自动切换）
//   2027 年基准 = 4,524（2026-12-31），与本地抓取历史无关
function computePeriod(records, latest, metricKey) {
  const latestYear = String(latest.date).slice(0, 4);
  const prevYear = String(Number(latestYear) - 1);
  const yearBase = YEAR_END_SNAPSHOTS.find(s => s.date.slice(0, 4) === prevYear)
    || YEAR_END_SNAPSHOTS[YEAR_END_SNAPSHOTS.length - 1];
  const YEAR_BASE_DATE = yearBase.date;
  const YEAR_BASE_VALUE = yearBase.value;

  const curVal = Number(latest[metricKey]) || 0;

  // 月度：自然月口径 —— 基线取「上个月最后一条记录」，
  // 即 本月新增 = 当前累计 − 上月末累计（跨月自动重置）
  const monthKeyOfLatest = String(latest.date).slice(0, 7);   // YYYY-MM
  const monthStart = monthKeyOfLatest + '-01';
  const beforeMonth = records.filter(r => r.date < monthStart);
  const monthBase = beforeMonth.length
    ? beforeMonth[beforeMonth.length - 1]
    : (records.find(r => r.date >= monthStart) || null);      // 首月无上月末，退回本月首条
  let monthDelta;
  if (!monthBase) {
    monthDelta = { value: 0, baseline_date: null, baseline_value: null, has_baseline: false,
                   baseline_source: '缺少上月数据', is_partial: true };
  } else {
    const baseVal = Number(monthBase[metricKey]) || 0;
    monthDelta = {
      value: Math.max(0, curVal - baseVal),
      baseline_date: monthBase.date,
      baseline_value: baseVal,
      has_baseline: true,
      baseline_source: beforeMonth.length ? '上月最后一条记录' : '本月首条记录（数据起点）',
      is_partial: !beforeMonth.length,
    };
  }

  // 年度：固定基准值，不依赖本地历史（按年份取上一年末官方累计）
  const yearDelta = {
    value: Math.max(0, curVal - YEAR_BASE_VALUE),
    baseline_date: YEAR_BASE_DATE,
    baseline_value: YEAR_BASE_VALUE,
    has_baseline: true,
    baseline_source: yearBase.source,
  };

  return {
    month_key: monthKeyOfLatest,
    month_baseline_date: monthBase ? monthBase.date : null,
    year_baseline_date: YEAR_BASE_DATE,
    month_delta: monthDelta,
    year_delta: yearDelta,
  };
}

// ============================================================
// 每月新建数量（换电站 / 充电站）
// 规则：
//   每月新增 = 该月最后一条记录累计 − 基线累计
//   基线取值：
//     · 首个月份 → 该月第一条记录（项目起点，2026-09-07）
//     · 后续月份 → 上一个月的最后一条记录（即上月末累计）
// 持久化：结果写入 data/monthly_new.json 累积保存。
//   每次重算后与旧快照合并 —— 旧快照中已存在的月份若当前 history
//   无法再算出来（例如历史被清理），仍予保留，保证月度数据不丢。
// ============================================================
const MONTHLY_SNAPSHOT = path.join(DATA_DIR, 'monthly_new.json');

// 2026 年 1-8 月官方月末换电站累计（蔚来官网 power-articles 补能网络公告，中国境内口径）
// 项目自 2026-09-07 才开始抓取，这 8 个月用官方月末快照回溯补齐；
// 2026-09-30 官方 4,155 与本地抓取完全一致，口径可无缝衔接。
const OFFICIAL_SWAP_MONTHS = [
  { month:'2026-01', start_date:'2026-01-01', end_date:'2026-01-31', days:31,
    baseline_date:'2025-12-31', baseline_value:3676, end_value:3726, source:'蔚来官网 NO.3726' },
  { month:'2026-02', start_date:'2026-02-01', end_date:'2026-02-28', days:28,
    baseline_date:'2026-01-31', baseline_value:3726, end_value:3751, source:'蔚来官网 NO.3751' },
  { month:'2026-03', start_date:'2026-03-01', end_date:'2026-03-31', days:31,
    baseline_date:'2026-02-28', baseline_value:3751, end_value:3786, source:'蔚来官网 NO.3774' },
  { month:'2026-04', start_date:'2026-04-01', end_date:'2026-04-30', days:30,
    baseline_date:'2026-03-31', baseline_value:3786, end_value:3838, source:'蔚来官网 NO.3822' },
  { month:'2026-05', start_date:'2026-05-01', end_date:'2026-05-31', days:31,
    baseline_date:'2026-04-30', baseline_value:3838, end_value:3886, source:'蔚来官网 NO.3886' },
  { month:'2026-06', start_date:'2026-06-01', end_date:'2026-06-30', days:30,
    baseline_date:'2026-05-31', baseline_value:3886, end_value:3956, source:'蔚来官网 NO.3956' },
  { month:'2026-07', start_date:'2026-07-01', end_date:'2026-07-31', days:31,
    baseline_date:'2026-06-30', baseline_value:3956, end_value:3991, source:'蔚来官网 NO.3990/3991' },
  { month:'2026-08', start_date:'2026-08-01', end_date:'2026-08-30', days:30,
    baseline_date:'2026-07-31', baseline_value:3991, end_value:4058, source:'蔚来官网 NO.4052（8/30 月末公告）' },
];

// 2026 年 1-8 月官方月末充电站累计（蔚来官网 power-articles 补能网络公告，中国境内口径）
// 基准 2025-12-31 = 4,852 座来自蔚来 2025 ESG 报告「蔚来中国充换电网络 *截至2025.12.31」；
// 2026-09-30 官方 5,337 与本地抓取完全一致，口径可无缝衔接。
const OFFICIAL_CHARGE_MONTHS = [
  { month:'2026-01', start_date:'2026-01-01', end_date:'2026-01-31', days:31,
    baseline_date:'2025-12-31', baseline_value:4852, end_value:4896, source:'蔚来官网 NO.3722' },
  { month:'2026-02', start_date:'2026-02-01', end_date:'2026-02-28', days:28,
    baseline_date:'2026-01-31', baseline_value:4896, end_value:4933, source:'蔚来官网 NO.3751' },
  { month:'2026-03', start_date:'2026-03-01', end_date:'2026-03-31', days:31,
    baseline_date:'2026-02-28', baseline_value:4933, end_value:4960, source:'蔚来官网 NO.3783' },
  { month:'2026-04', start_date:'2026-04-01', end_date:'2026-04-30', days:30,
    baseline_date:'2026-03-31', baseline_value:4960, end_value:5009, source:'蔚来官网 NO.3822' },
  { month:'2026-05', start_date:'2026-05-01', end_date:'2026-05-31', days:31,
    baseline_date:'2026-04-30', baseline_value:5009, end_value:5047, source:'蔚来官网 NO.3885' },
  { month:'2026-06', start_date:'2026-06-01', end_date:'2026-06-30', days:30,
    baseline_date:'2026-05-31', baseline_value:5047, end_value:5096, source:'蔚来官网 NO.3949' },
  { month:'2026-07', start_date:'2026-07-01', end_date:'2026-07-31', days:31,
    baseline_date:'2026-06-30', baseline_value:5096, end_value:5153, source:'蔚来官网 NO.3990' },
  { month:'2026-08', start_date:'2026-08-01', end_date:'2026-08-31', days:31,
    baseline_date:'2026-07-31', baseline_value:5153, end_value:5240, source:'蔚来官网 NO.4059' },
];

const OFFICIAL_MONTHS_BY_METRIC = {
  swap: OFFICIAL_SWAP_MONTHS,
  charge: OFFICIAL_CHARGE_MONTHS,
};

// 需要统计月度新增的两个指标
const MONTHLY_METRICS = [
  { key: 'swap_station_num_for_com',            metric: 'swap',  label: '每月新建换电站数量', color: '#1E88E5' },
  { key: 'power_charge_station_device_num_total', metric: 'charge', label: '每月新建充电站数量', color: '#FB8C00' },
];

// 把记录按月份分组，返回 Map<YYYY-MM, records[]>（records 已按日期升序）
function groupByMonth(records) {
  const map = new Map();
  for (const r of records) {
    const m = monthKey(r.date);
    if (!map.has(m)) map.set(m, []);
    map.get(m).push(r);
  }
  for (const arr of map.values()) arr.sort((a, b) => a.date.localeCompare(b.date));
  return map;
}

function computeMonthlyNew(records) {
  const byMonth = groupByMonth(records);
  const months = Array.from(byMonth.keys()).sort(); // 升序，如 ['2026-09','2026-10']

  // 先读取旧快照，作为历史保护基线
  let snapshot = { months: {} };
  if (fs.existsSync(MONTHLY_SNAPSHOT)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(MONTHLY_SNAPSHOT, 'utf-8'));
      if (parsed && typeof parsed.months === 'object') snapshot = parsed;
    } catch (_) { /* 损坏则忽略，重新生成 */ }
  }

  // 用当前 history 重算每个可得月份
  const computed = {};
  let prevMonthEnd = null; // 上月末的各指标值，用于作为本月基线

  for (const m of months) {
    const recs = byMonth.get(m);
    const first = recs[0];
    const last = recs[recs.length - 1];

    // 基线：优先用上月末；若没有上个月（即首月），用本月第一条记录
    const baseSource = prevMonthEnd ? prevMonthEnd.record : first;
    const isFirstMonth = !prevMonthEnd;

    const entry = {
      month: m,
      start_date: first.date,
      end_date: last.date,
      // 自然月口径：本月 1 日 → 月末（或最新一天）
      period_start: `${m}-01`,
      period_end: last.date,
      days: recs.length,
      // 首月数据起点晚于 1 日（如 9/7 才开始抓），该月不是完整自然月
      is_partial: first.date !== `${m}-01`,
      is_complete: false, // 稍后统一修正
    };
    for (const mm of MONTHLY_METRICS) {
      const endVal = Number(last[mm.key]) || 0;
      const baseVal = Number(baseSource[mm.key]) || 0;
      entry[mm.metric] = {
        baseline_date: baseSource.date,
        baseline_value: baseVal,
        end_value: endVal,
        new_count: Math.max(0, endVal - baseVal),
        is_first_month: isFirstMonth,
      };
    }
    // 首个月份（2026-09）缺少本地 8 月历史时，用官方 8 月末累计作为跨月基线，
    // 使 9 月换电站（4,155 − 4,058 = 97）与充电站（5,337 − 5,240 = 97）都恢复为完整自然月。
    if (isFirstMonth) {
      const [y, mo] = m.split('-').map(Number);
      const prevDate = new Date(Date.UTC(y, mo - 2, 1));
      const prevMonth = `${prevDate.getUTCFullYear()}-${pad(prevDate.getUTCMonth() + 1)}`;
      for (const mm of MONTHLY_METRICS) {
        const officialPrev = (OFFICIAL_MONTHS_BY_METRIC[mm.metric] || []).find(o => o.month === prevMonth);
        if (officialPrev) {
          const endVal = Number(last[mm.key]) || 0;
          entry[mm.metric] = {
            baseline_date: officialPrev.end_date,
            baseline_value: officialPrev.end_value,
            end_value: endVal,
            new_count: Math.max(0, endVal - officialPrev.end_value),
            is_first_month: false,
            is_partial: false,
            source: `基线来自官方月末快照（${officialPrev.source}）`,
          };
        }
      }
    }
    computed[m] = entry;
    prevMonthEnd = { month: m, record: last };
  }

  // 合并：以 computed 为准，但保留快照里已完结、当前算不出来的月份
  const merged = Object.assign({}, snapshot.months);
  // 注入 2026-01..08 官方月末快照（换电站 + 充电站，逐指标合并）
  for (const metric of Object.keys(OFFICIAL_MONTHS_BY_METRIC)) {
    for (const o of OFFICIAL_MONTHS_BY_METRIC[metric]) {
      const old = merged[o.month] || {};
      merged[o.month] = Object.assign({}, old, {
        month: o.month,
        start_date: o.start_date,
        end_date: o.end_date,
        period_start: `${o.month}-01`,
        period_end: o.end_date,
        days: o.days,
        is_partial: false,
        [metric]: {
          baseline_date: o.baseline_date,
          baseline_value: o.baseline_value,
          end_value: o.end_value,
          new_count: o.end_value - o.baseline_value,
          is_first_month: false,
          is_partial: false,
          period_end: o.end_date,
          source: o.source,
        },
      });
    }
  }
  for (const m of Object.keys(computed)) {
    merged[m] = Object.assign({}, merged[m] || {}, computed[m]);
  }

  // 标记完结状态：最后一个有数据的月份为「进行中」，其余为已完结
  const keys = Object.keys(merged).sort();
  const lastKey = keys[keys.length - 1];
  for (const k of keys) {
    merged[k].is_complete = k !== lastKey;
  }

  // 输出给前端的有序数组（按指标过滤无数据的月份，并使用指标级 is_partial）
  const toArray = metric => keys.filter(k => {
    const d = merged[k][metric];
    return d && d.new_count != null && d.end_value != null;
  }).map(k => {
    const e = merged[k];
    const d = e[metric];
    return {
      month: k,
      new_count: Number(d.new_count) || 0,
      end_value: Number(d.end_value) || 0,
      baseline_value: Number(d.baseline_value) || 0,
      baseline_date: d.baseline_date || null,
      is_complete: !!e.is_complete,
      is_first_month: !!d.is_first_month,
      is_partial: d.is_partial !== undefined
        ? !!d.is_partial
        : (e.is_partial !== undefined ? !!e.is_partial : !!(e.start_date && !e.start_date.endsWith('-01'))),
      source: d.source || null,
      period_start: e.period_start || `${k}-01`,
      period_end: d.period_end || e.period_end || null,
      days: Number(e.days) || 0,
    };
  });

  const out = {
    generated_at: new Date().toISOString(),
    months: merged,
  };
  fs.writeFileSync(MONTHLY_SNAPSHOT, JSON.stringify(out, null, 2), 'utf-8');

  // 供 dashboard.json 使用
  const result = {
    labels: keys,
    series: {},
  };
  for (const mm of MONTHLY_METRICS) {
    result.series[mm.metric] = {
      key: mm.key, label: mm.label, color: mm.color, points: toArray(mm.metric),
    };
  }
  return result;
}

// ============================================================
// 每日新增换电站数量（逐日滚动）
// 口径：
//   当日新增 = 当日累计 − 上一条记录的累计（跨月时基线即上月末记录）
//   某天没有抓到数据 → new_count = null（图上留空，不用 0 伪装）
// 输出三套视图，前端可切换：
//   points = 当前自然月（默认视图，跨月自动切新月份）
//   last30 = 最近 30 个自然日（滚动窗口）
//   all    = 自首次抓取以来的全部逐日数据
// 说明：history 每天抓 2 次、同日覆盖，故正常情况每天一条记录。
// ============================================================
const DAILY_NEW_METRIC = 'swap_station_num_for_com';

function dateRange(start, end) {
  const out = [];
  const d = new Date(start + 'T00:00:00Z');
  const e = new Date(end + 'T00:00:00Z');
  while (d <= e) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function summarizeDaily(points) {
  let total = 0, counted = 0;
  for (const p of points) {
    if (p.new_count === null || p.new_count === undefined) continue;
    total += p.new_count;
    counted += 1;
  }
  return { total_new: total, days_counted: counted, days_total: points.length };
}

function computeDailyNew(records) {
  if (!records || !records.length) {
    return {
      month: null, month_label: null, start_date: null, end_date: null,
      metric_key: DAILY_NEW_METRIC, label: '本月每日新增换电站数量',
      unit: '座', points: [], last30: [], all: [],
      total_new: 0, days_counted: 0, days_total: 0,
    };
  }

  const sorted = records.slice().sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map(sorted.map(r => [r.date, r]));
  const firstDate = sorted[0].date;
  const lastDate = sorted[sorted.length - 1].date;

  // 连续逐日序列（缺失日留空）
  const all = [];
  let prevVal = null, prevDate = null;
  for (const date of dateRange(firstDate, lastDate)) {
    const rec = byDate.get(date);
    if (!rec) {
      all.push({
        date, new_count: null, end_value: null,
        baseline_date: prevDate, baseline_value: null, missing: true,
      });
      continue;
    }
    const curVal = Number(rec[DAILY_NEW_METRIC]) || 0;
    if (prevVal === null) {
      // 首次抓取当天没有前值可比，不计入新增
      all.push({
        date, new_count: null, end_value: curVal,
        baseline_date: null, baseline_value: null, missing: false, is_first: true,
      });
    } else {
      all.push({
        date,
        new_count: Math.max(0, curVal - prevVal),
        end_value: curVal,
        baseline_date: prevDate,
        baseline_value: prevVal,
        missing: false,
      });
    }
    prevVal = curVal;
    prevDate = date;
  }

  const targetMonth = monthKey(lastDate);
  const points = all.filter(p => monthKey(p.date) === targetMonth);
  const last30 = all.slice(-30);
  const s = summarizeDaily(points);

  return {
    month: targetMonth,
    month_label: `${targetMonth.slice(0, 4)} 年 ${Number(targetMonth.slice(5, 7))} 月`,
    start_date: `${targetMonth}-01`,
    end_date: lastDate,
    metric_key: DAILY_NEW_METRIC,
    label: '本月每日新增换电站数量',
    unit: '座',
    points,
    last30,
    all,
    total_new: s.total_new,
    days_counted: s.days_counted,
    days_total: s.days_total,
    stats: {
      month: s,
      last30: summarizeDaily(last30),
      all: summarizeDaily(all),
    },
  };
}

function main() {
  if (!fs.existsSync(HIST)) {
    console.error('[ERROR] history.json not found. Run scraper first.');
    process.exit(1);
  }
  const records = JSON.parse(fs.readFileSync(HIST, 'utf-8'));
  if (!records.length) {
    console.error('[ERROR] history.json is empty.');
    process.exit(1);
  }
  records.sort((a, b) => a.date.localeCompare(b.date));

  const latest = records[records.length - 1];
  const prev = records.length > 1 ? records[records.length - 2] : null;

  const daily = buildDaily(records);
  const weekly = buildWeekly(records);
  const monthly = buildMonthly(records);
  const yearly = buildYearly(records);

  const latestCards = {};
  for (const metric of METRICS) {
    const cur = Number(latest[metric.key]) || 0;
    let delta = null, deltaDays = null;
    if (prev) {
      delta = cur - (Number(prev[metric.key]) || 0);
      // 日期差
      deltaDays = Math.round((new Date(latest.date) - new Date(prev.date)) / 86400000);
    }
    latestCards[metric.key] = {
      label: metric.label,
      short: metric.short,
      value: cur,
      delta,
      delta_days: deltaDays,
      prev_value: prev ? Number(prev[metric.key]) : null,
    };
  }

  const dashboard = {
    generated_at: new Date().toISOString(),
    latest_date: latest.date,
    total_days: records.length,
    metrics: METRICS,
    latest: latestCards,
    daily: daily.series,
    weekly: weekly.series,
    monthly: monthly.series,
    yearly: yearly.series,
    // 每月新建数量（换电站 / 充电站）—— 柱状图数据源
    monthly_new: computeMonthlyNew(records),
    // 每日新增换电站数量（从 2026-09-26 起）—— 柱状图数据源
    daily_new: computeDailyNew(records),
    // 每年新增换电站统计表（2025 / 2026 / 本年进行中）
    yearly_new: computeYearlyNew(latest),
    meta: {
      daily_count: daily.count,
      weekly_count: weekly.count,
      monthly_count: monthly.count,
      yearly_count: yearly.count,
      first_date: records[0].date,
    },
    // 本期新增（"本月新增换电站" / "本年新增换电站"）
    // 基线 = 严格 < 周期起点的最后一条记录的累计换电站数
    period: computePeriod(records, latest, PERIOD_METRIC),
  };

  fs.writeFileSync(OUT, JSON.stringify(dashboard, null, 2), 'utf-8');
  console.log(`[OK] dashboard.json generated (${records.length} days).`);
  console.log('  最新:', latest.date, '充换电站总数=', latest.power_swap_charge_device_num_total,
    '换电站=', latest.swap_station_num_for_com, '高速换电站=', latest.intercity_swap_station_num);
}

main();
