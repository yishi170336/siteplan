import { useEffect, useState } from "react";
import {
  Plan,
  areaText,
  stamp,
  duration,
  pct,
  windowNames,
  fmt,
  types,
} from "./types";

type Live = {
  stations: string[];
  windows: number[];
  last: number | null;
  ttl: number;
  now: number;
  samples: {
    station: string;
    ts: number;
    frequencyMHz: number;
    bandwidthHz: number;
    powerDbm: number;
    noiseDbm: number;
    fresh: boolean;
  }[];
};
const localTime = (timestamp: number) =>
  new Date(timestamp * 1000).toLocaleTimeString("zh-CN", { hour12: false });

export function useLive(key?: string) {
  const [status, set] = useState<{
    key: string;
    data?: Live;
    error?: boolean;
  }>();
  useEffect(() => {
    if (!key) return;
    let done = false,
      timer = 0;
    const controller = new AbortController();
    async function poll() {
      try {
        const res = await fetch("/api/monitor/" + key, {
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(4500),
          ]),
        });
        if (!res.ok) throw Error();
        const data = await res.json();
        if (!done) set({ key: key!, data });
      } catch {
        if (!done) set({ key: key!, error: true });
      }
      if (!done) timer = window.setTimeout(poll, 2000);
    }
    poll();
    return () => {
      done = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [key]);
  return status?.key === key ? status : undefined;
}

export function LivePanel({
  a,
  state,
}: {
  a: Plan;
  state: ReturnType<typeof useLive>;
}) {
  const d = state?.data;
  return (
    <article className="basis live">
      <h3>
        {state?.error
          ? "本机接口不可用"
          : !d
            ? "正在检查采集状态"
            : d.stations.length
              ? d.stations.length + " 个节点正在上报"
              : d.last
                ? "上报已中断"
                : "暂无采集数据"}
      </h3>
      {d?.last ? (
        <p>
          最近上报 {localTime(d.last)}。按站和频窗展示最新记录，超过 {d.ttl}{" "}
          秒标记为历史。
        </p>
      ) : (
        <p>
          接入本机采集设备后，这里显示实测频率、带宽和功率。地图覆盖来自独立的部署测算。
        </p>
      )}
      {d?.samples.length ? (
        <>
          <table>
            <thead>
              <tr>
                <th>站号</th>
                <th>时间</th>
                <th>频率 MHz</th>
                <th>带宽 kHz</th>
                <th>功率 dBm</th>
                <th>噪底 dBm</th>
              </tr>
            </thead>
            <tbody>
              {d.samples.map((v, i) => (
                <tr key={i}>
                  <td>{v.station}</td>
                  <td>
                    {localTime(v.ts)}
                    {!v.fresh && " · 历史"}
                  </td>
                  <td>{v.frequencyMHz}</td>
                  <td>{v.bandwidthHz / 1000}</td>
                  <td>{v.powerDbm}</td>
                  <td>{v.noiseDbm}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      <details open={!d?.last}>
        <summary>本机设备接入</summary>
        <code>POST /api/monitor/{a.id}</code>
        <p>
          采集程序使用方案内的站号上报带时间戳的测量摘要。格式见项目「实时接入.md」。每
          2 秒刷新，保留近 30 分钟内至多 12,000 条摘要，重启清空。
        </p>
      </details>
    </article>
  );
}

export const outcomes = [
  "持续覆盖",
  "新增覆盖较少，暂缓建设",
  "仅有待勘察的山地候选",
  "当前候选无法持续覆盖",
  "保留边界缓冲，未设贴边站",
];

export function Breakdown({
  a,
  printing = false,
}: {
  a: Plan;
  printing?: boolean;
}) {
  const { practical: p, collection: c, mission, utilization: u } = a,
    s = a.decision?.stages,
    packing = a.optimization?.packing,
    all = a.stats[4];
  return (
    <article className="basis review">
      <h3>{c ? "覆盖范围" : "历史测算结果"}</h3>
      <p>
        选区 {areaText(a.area)} km²，持续覆盖{" "}
        {areaText((a.area * all.fixed) / 100)} km²，占 {pct(all.fixed)}。
        {c
          ? "每个网格的所有测点须在全周每个采样时刻均满足四个频窗的接收条件。"
          : "本记录保留旧版计算口径，重新测算可按当前采集模型生成新方案。"}
      </p>
      {c && (
        <>
          <table>
            <thead>
              <tr>
                <th>采集频窗</th>
                <th>持续覆盖</th>
                <th>最差时刻</th>
                <th>曾覆盖</th>
                <th>最长空档</th>
              </tr>
            </thead>
            <tbody>
              {[0, 2, 3, 1, 4].map((i) => {
                const v = a.stats[i];
                return (
                  <tr key={i}>
                    <td>{windowNames[i] ?? "全部频窗"}</td>
                    <td>{pct(v.fixed)}</td>
                    <td>{pct(v.min)}</td>
                    <td>{pct(v.ever)}</td>
                    <td>{duration(v.gap)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p>
            全周每个频窗都具备至少两路独立接收条件的面积占 {pct(c.crossCheck)}。
          </p>
          {a.optimization && (
            <>
              <h3>覆盖与最少站数</h3>
              {packing && s && a.boundary && (
                <>
                  <div className="line">
                    地面常驻 · {a.counts[0]} 座
                    <b>{areaText(a.optimization.groundPoolArea)} km²</b>
                  </div>
                  <div className="line">
                    天基过境 · {a.counts[1]} 颗
                    <b>
                      +{areaText(a.optimization.space?.areaHours ?? 0)} km²·小时
                    </b>
                  </div>
                  <div className="line">
                    机动补缺 · {a.counts[2]} 架
                    <b>+{areaText(a.boundary.airGain)} km²</b>
                  </div>
                  <p>
                    天基只补充过境时的 1995 MHz
                    接收。无人机补缺按全周四窗持续覆盖的净增面积计算，增加了
                    {(all.fixed - s.groundCoverage[4]).toFixed(1)}{" "}
                    个百分点。多机共同补足的网格只计一次，单机撤除损失不能相加。
                  </p>
                  <p>
                    地面站中有 {packing.pairs}{" "}
                    对等效圆轻微相交。最大重叠深度占较小核验半径的{" "}
                    {pct(100 * packing.overlap)}，上限为{" "}
                    {pct(100 * packing.maxOverlap)}。 额外损失 3 dB
                    时，地面站仍能持续覆盖 {areaText(packing.robustArea)} km²。
                    {packing.locked != null &&
                      "机动补缺保留全部 " + packing.locked + " 座地面站。"}
                  </p>
                  {packing.locked != null && (
                    <p>
                      补查 {packing.extraSites}{" "}
                      处地面候选。复核站距及链路后，没有可单独增设并扩大四窗覆盖的地面站。
                      {packing.launchBases} 座地面站附近有符合筛选条件的起降点。
                      {a.counts[2] > 0 && (
                        <>
                          每站最多支持一条航线。维持图示巡航覆盖每天需要{" "}
                          {24 * a.counts[2]}{" "}
                          机时，尚未计入转场、换电与轮换。停飞时以地面常驻覆盖{" "}
                          {pct(s.groundCoverage[4])} 为准。
                        </>
                      )}
                    </p>
                  )}
                </>
              )}
              <div className="line">
                地面与无人机合计<b>{a.optimization.units} 个节点</b>
              </div>
              <div className="line">
                四窗持续覆盖<b>{areaText(a.optimization.reachableArea)} km²</b>
              </div>
              <p>
                {packing ? (
                  <>
                    {a.optimization.reachProven
                      ? "各阶段已达到对应候选集的最大覆盖。"
                      : "限时求解得到可行方案，尚未证明各阶段均已达到最大覆盖。"}
                    {a.optimization.minimumProven
                      ? "各阶段已在相应覆盖下核验最少设备数。"
                      : "尚未证明当前站数最少。"}
                    按地面、天基、机动依次选址，结果限于候选位置、巡航路线和采样精度。
                  </>
                ) : (
                  <>
                    {a.optimization.reachProven
                      ? "已求得本次候选能覆盖的最大面积。"
                      : "限时内找到的可行面积，尚未证明达到最大。"}
                    {a.optimization.minimumProven
                      ? "已证明保持该面积所需的最少节点数为 " +
                        a.optimization.units +
                        "。"
                      : "保持该面积至少需要 " +
                        a.optimization.lowerBound +
                        " 个节点，尚未证明当前数量最少。"}{" "}
                    结果限于本次候选站址、航线、采样精度与参考信号。
                  </>
                )}
              </p>
              <p>
                筛选后有 {a.siting?.groundCandidates} 处地面候选，核验{" "}
                {a.siting?.flightCandidates} 条航线，形成{" "}
                {a.optimization.alternatives}{" "}
                个可选航线与频窗组合。点选单站可查看撤除后损失的覆盖面积。
              </p>
              {!!a.optimization.options?.length && (
                <>
                  <table>
                    <thead>
                      <tr>
                        <th>保留面积</th>
                        <th>地面站</th>
                        <th>无人机</th>
                        <th>覆盖 km²</th>
                        <th>数量核验</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>当前方案</td>
                        <td>{a.counts[0]}</td>
                        <td>{a.counts[2]}</td>
                        <td>{areaText(a.optimization.reachableArea)}</td>
                        <td>
                          {a.optimization.minimumProven ? "最少" : "可行"}
                        </td>
                      </tr>
                      {a.optimization.options.map((o) => (
                        <tr key={o.percent}>
                          <td>至少 {o.percent}%</td>
                          <td>{o.ground}</td>
                          <td>{o.routes}</td>
                          <td>{areaText(o.area)}</td>
                          <td>{o.proven ? "最少" : "可行"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p>
                    保留比例以当前方案的持续覆盖面积为基准。后两行供精简设备时比较，地图显示第一行。
                    {packing?.locked != null &&
                      "精简方案保持地面站不变，只减少航线。"}
                  </p>
                </>
              )}
              {a.optimization.space && (
                <p>
                  在最多 {a.optimization.space.capacity} 个共享名额内，从{" "}
                  {a.optimization.space.candidates} 条有效轨道中选取{" "}
                  {a.counts[1]} 条。{packing && "以地面站为基准，"}
                  按地点和时刻去重后，1995 MHz 额外可采集{" "}
                  {areaText(a.optimization.space.areaHours)} km²·小时。
                  {a.optimization.space.proven
                    ? "已核验该候选集的最优组合。"
                    : "限时内未证明最优。"}
                </p>
              )}
            </>
          )}
          {a.boundary && (
            <>
              <h3>边界外溢与空中补盲</h3>
              {a.boundary.strict ? (
                <p>
                  按 1 W
                  参考信号校准每座地面站的四窗门限。区外独立复核覆盖全部地面站，以下比较同一批站点校准前后及空中补盲结果。
                </p>
              ) : (
                a.boundary.setback != null && (
                  <p>
                    地面站向内退让 {a.boundary.setback.toFixed(2)} km，排除{" "}
                    {a.boundary.rejected} 处贴边候选。
                    {a.boundary.nearest != null && (
                      <>最近一座距边界 {a.boundary.nearest.toFixed(2)} km。</>
                    )}
                    按新增覆盖和投入取舍，未设覆盖率下限。
                  </p>
                )
              )}
              <table>
                <thead>
                  <tr>
                    <th>阶段</th>
                    <th>区内持续覆盖</th>
                    <th>区外四窗覆盖</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{a.boundary.strict ? "校准前" : "地面初选"}</td>
                    <td>{pct(a.boundary.insideBefore ?? 0)}</td>
                    <td>{areaText(a.boundary.before[4])} km²</td>
                  </tr>
                  <tr>
                    <td>{a.boundary.strict ? "校准后" : "地面优化"}</td>
                    <td>{pct(s?.groundCoverage[4] ?? 0)}</td>
                    <td>{areaText(a.boundary.after[4])} km²</td>
                  </tr>
                  <tr>
                    <td>补盲后</td>
                    <td>{pct(all.fixed)}</td>
                    <td>{areaText(a.boundary.network[4])} km²</td>
                  </tr>
                </tbody>
              </table>
              <details open={printing}>
                <summary>各频窗区外持续覆盖</summary>
                <table>
                  <tbody>
                    {[0, 2, 3, 1].map((i) => (
                      <tr key={i}>
                        <td>{windowNames[i]}</td>
                        <td>{areaText(a.boundary!.network[i])} km²</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
              <p>
                {a.boundary.strict ? (
                  "地面站四窗分别核验通过。"
                ) : (
                  <>
                    调整 {a.boundary.moved} 座，撤并 {a.boundary.removed} 座，
                    {a.boundary.sectors ?? 0} 座采用定向接收假设。
                  </>
                )}
                区外只统计边界外 {a.boundary.width} km，采样间隔约{" "}
                {a.boundary.step} km，带外未评估。
                {a.boundary.unknown > 0 && "部分地形缺失，已从区外统计中排除。"}
              </p>
              <p>
                {mission?.routes ? (
                  <>
                    无人机值守 {mission.routes} 条航线，区内新增{" "}
                    {areaText(a.boundary.airGain)} km² 持续覆盖。
                    {mission.singleAircraft
                      ? "每条航线 1 架，按连续巡航计算。"
                      : "沿用历史设备配置。"}
                  </>
                ) : (
                  "未选用空中补盲航线。"
                )}
                卫星只计有效过境时刻。
              </p>
            </>
          )}
          {all.dayMin && (
            <>
              <h3>每天最低覆盖率</h3>
              <div className="week-min">
                {all.dayMin.map((v, i) => (
                  <div key={i}>
                    <span>第 {i + 1} 天</span>
                    <b>{pct(v)}</b>
                  </div>
                ))}
              </div>
            </>
          )}
          {p && (
            <>
              {!a.optimization && (
                <>
                  <h3>投入与覆盖</h3>
                  <table>
                    <thead>
                      <tr>
                        <th>方案</th>
                        <th>地面站</th>
                        <th>航线</th>
                        <th>成本分</th>
                        <th>各窗平均</th>
                        <th>全部频窗</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.comparisons.map((v, i) => (
                        <tr key={i}>
                          <td>
                            {
                              ["尽量补齐", "放宽投入", "常规投入", "收紧投入"][
                                i
                              ]
                            }
                          </td>
                          <td>{v.ground}</td>
                          <td>{v.routes}</td>
                          <td>{v.cost}</td>
                          <td>{pct(v.mean)}</td>
                          <td>{pct(v.joint)}</td>
                        </tr>
                      ))}
                      <tr>
                        <td>
                          <b>推荐组合</b>
                        </td>
                        <td>{a.counts[0]}</td>
                        <td>{mission?.routes}</td>
                        <td>{p.cost}</td>
                        <td>
                          {pct(
                            a.stats
                              .slice(0, 4)
                              .reduce((sum, v) => sum + v.fixed / 4, 0),
                          )}
                        </td>
                        <td>{pct(all.fixed)}</td>
                      </tr>
                    </tbody>
                  </table>
                  <p>
                    {a.boundary
                      ? "前四行为地面站初选，推荐组合已计入边界优化、空中补盲和过境复核。"
                      : "前四行比较地面站和空中航线，最后一行计入站址合并及过境复核。"}
                    常规投入每 100 成本分至少增加约{" "}
                    {areaText(p.comparisons[2].floor)} km²
                    加权覆盖。成本分用于比较施工和起降条件。
                  </p>
                </>
              )}
              {p.areas.slice(1).some((x) => x > 0) && (
                <>
                  <h3>未持续覆盖的区域</h3>
                  {outcomes.slice(1).map(
                    (label, i) =>
                      p.areas[i + 1] > 0 && (
                        <div className="line" key={label}>
                          {packing && i === 0 ? "受站距与组合选择限制" : label}
                          <b>{areaText(p.areas[i + 1])} km²</b>
                        </div>
                      ),
                  )}
                  <p>
                    其中 {areaText(p.intermittent)} km²
                    在部分时刻可采集。山区步行候选 {p.remoteCandidates}{" "}
                    处，尚未核实供电和回传。
                  </p>
                </>
              )}
            </>
          )}
          {s && (
            <>
              <h3>补盲效果</h3>
              <p>
                {s.backbone > 0 && (
                  <>
                    {s.backbone} 座骨干站持续覆盖 {pct(s.backboneCoverage[4])}，
                  </>
                )}
                地面共 {s.infill + s.backbone} 座，持续覆盖{" "}
                {pct(s.groundCoverage[4])}，全网为 {pct(all.fixed)}。
                {s.lowerBound > 0 &&
                  "按现有候选集，维持现有常态覆盖至少需要 " +
                    s.lowerBound +
                    " 座地面站。"}
              </p>
              <p>
                网格边长 {a.step} km，每格 {s.probes} 个测点。水域占{" "}
                {pct(a.siting!.water)}，坡度或道路受限占{" "}
                {pct(a.siting!.restricted)}，水域仍计入覆盖分母。
              </p>
            </>
          )}
          {u && (
            <details open={printing}>
              <summary>站址利用与重叠</summary>
              <p>
                地面初选 {u.initial} 座，最终 {a.counts[0]}{" "}
                座。接收重数按各可采集测点的面积加权。主值守分配保留备用链路。
              </p>
              <table>
                <thead>
                  <tr>
                    <th>频窗</th>
                    <th>初选重数</th>
                    <th>优化后</th>
                    <th>主值守站</th>
                    <th>值守重数</th>
                  </tr>
                </thead>
                <tbody>
                  {windowNames.map((w, i) => (
                    <tr key={w}>
                      <td>{w}</td>
                      <td>{u.before.copies[i].toFixed(2)}</td>
                      <td>{u.after.copies[i].toFixed(2)}</td>
                      <td>{u.bands[i]}</td>
                      <td>{u.primary.copies[i].toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          <details open={printing}>
            <summary>信号功率与接收门限</summary>
            <p>
              固定站址，只改变参考源功率。全周四窗持续覆盖分别为{" "}
              {c.levels
                .map(
                  (v) => 10 ** ((v.eirp - 30) / 10) + " W 时 " + pct(v.fixed),
                )
                .join("，")}
              。
            </p>
            <p>
              固定参考源功率，改变接收门限。
              {a.sensitivity
                .map(
                  (v) =>
                    (v.delta > 0 ? "+" : "") +
                    v.delta +
                    " dB 时 " +
                    pct(v.fixed),
                )
                .join("，")}
              。
            </p>
          </details>
          <details open={printing}>
            <summary>轨道与航线</summary>
            {a.nodes
              .filter((n) => n.orb)
              .map((n) => (
                <p key={n.id}>
                  {n.id} · {n.alt / 1000} km，倾角 {n.orb?.inc.toFixed(2)}
                  °，升交点 {n.orb?.node.toFixed(2)}°，初相位{" "}
                  {n.orb?.phase.toFixed(2)}°，有效过境 {n.windows.length} 次，共{" "}
                  {duration(n.duration)}。
                </p>
              ))}
            {!a.counts[1] && <p>候选过境没有增加有效采集时长。</p>}
            {mission?.routes ? (
              <p>
                共 {mission.routes} 条航线，{a.counts[2]} 架无人机。
                {mission.singleAircraft &&
                  "每条航线对应 1 架，按理想连续巡航测算。"}
              </p>
            ) : (
              <p>本方案未选用无人机。</p>
            )}
          </details>
        </>
      )}
      {a.warnings.length > 0 && <p className="warn">{a.warnings.join("。")}</p>}
      <details open={printing}>
        <summary>部署清单 · {a.nodes.length} 个位置</summary>
        <table>
          <thead>
            <tr>
              <th>编号</th>
              <th>类型</th>
              <th>初始位置</th>
              <th>高度</th>
            </tr>
          </thead>
          <tbody>
            {a.nodes.map((n) => (
              <tr key={n.id}>
                <td>{n.id}</td>
                <td>{n.role ?? types[n.kind]}</td>
                <td>{fmt([n.lon, n.lat])}</td>
                <td>
                  {n.kind === "sat" ? n.alt / 1000 + " km" : n.alt + " m"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </article>
  );
}
