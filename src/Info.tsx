import { outcomes } from "./Mission";
import katex from "katex";
import { useEffect, useState } from "react";
import "katex/dist/katex.min.css";
import {
  Plan,
  Site,
  fmt,
  labels,
  windowLabel,
  windowNames,
  primaryNames,
  pct,
  stamp,
  areaText,
  position,
  duration,
  getFrame,
  receiverArea,
  sitingLabels,
  XY,
} from "./types";
import { ChevronRight } from "lucide-react";
const Formula = ({ s }: { s: string }) => (
  <div
    className="formula"
    dangerouslySetInnerHTML={{
      __html: katex.renderToString(s, { throwOnError: false }),
    }}
  />
);
export function Basis({ a }: { a: Plan }) {
  if (!a.collection)
    return (
      <article className="basis">
        <h3>历史方案</h3>
        <p>
          此记录保留生成时的站位和覆盖范围。点击「重新测算」可按当前模型生成独立方案。
        </p>
      </article>
    );
  return (
    <article className="basis">
      <h3>覆盖判定</h3>
      <p>
        在每个测点放置距地 1.5 m、窗内等效全向辐射功率 1 W
        的参考源，按各接收站的链路余量估算覆盖。四个参考频窗用于对比站址，参数已内置。
      </p>
      <table>
        <thead>
          <tr>
            <th>频窗</th>
            <th>带宽 kHz</th>
            <th>地面增益 dBi</th>
            <th>噪声系数 dB</th>
            <th>基础门限 dBm</th>
          </tr>
        </thead>
        <tbody>
          {a.profiles.map((v, i) => (
            <tr key={i}>
              <td>{windowNames[i]}</td>
              <td>{v.bw / 1000}</td>
              <td>{a.equipment.ground.gain[i]}</td>
              <td>{a.equipment.ground.nf[i]}</td>
              <td>{a.limits[i]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3>接收门限与余量</h3>
      <Formula s="P_{\min}=-174+10\log_{10} B_{\mathrm{Hz}}+NF+6+5" />
      <Formula s="L_{\mathrm{fs}}=32.45+20\log_{10}f_{\mathrm{MHz}}+20\log_{10}d_{\mathrm{km}}" />
      <Formula s="M=EIRP+G_r-L_{\mathrm{fs}}-L_{\mathrm{diff}}-L_{\mathrm{clutter}}-L_{\mathrm{air}}-L_{\mathrm{feed}}-P_{\min}" />
      <p>
        噪声系数按设备区分，信噪比取 6 dB，另留 5 dB 储备。路径按 4/3
        地球半径、主障碍单刃绕射、道路密度杂波及简化大气损耗估算。每窗取余量最高的接收站。网格内所有测点在全部
        60,480 个十秒采样时刻余量不低于零，才计入该窗的持续覆盖。
      </p>
      <h3>地图与统计</h3>
      <Formula s="r_{\mathrm{eq}}=\sqrt{A_{\mathrm{site}}/\pi}\qquad C=\frac{\sum_i A_i\,\mathbf{1}[\text{covered}_i]}{\sum_i A_i}" />
      <p>
        地图按测点位置插值成平滑轮廓，保留独立盲区。等效圆只比较各站区内接收面积。地面按选中频窗计算，空中按值守频窗计算，卫星仅在有效过境时显示。等效圆和覆盖轮廓分开显示。覆盖面积按网格与选区的相交部分加权，重叠只计一次。
      </p>
      {a.collection && (
        <p>
          过境小图显示模拟星下点轨迹。全网时间轴的紫色斜线表示卫星在 1995 MHz
          的接收范围，实色紫表示它为当前筛选补足的部分。「过境对比」固定同一时刻、同一频窗，对比加入卫星前后的覆盖面积。
        </p>
      )}
      {a.boundary?.strict ? (
        <>
          <h3>地面站边界校验</h3>
          <Formula s="D_i=\min_{p\in\partial\Omega}d(i,p)-0.002\ \mathrm{km}" />
          <Formula s="T_{if}=\max(P_{\min,f}, EIRP_f+G_f-L_{\mathrm{feed}}-L_{\mathrm{fs}}(f,D_i))" />
          <p>
            每个站按最近边界和地图投影中较小的净距留出 2
            米。四窗分别设定门限，向上取整至 0.1
            dB，必要时继续提高，确保离散测点换算的等面积圆也能放下。使用本站门限替换基础门限计算余量。按
            1 W
            参考源，即使忽略地形损耗也不能越界。更强信号和现场误差可能改变范围。
          </p>
          {a.optimization?.packing ? (
            <>
              <h3>地面站间距与弱覆盖</h3>
              <Formula s="d_{ij} \ge r_i+r_j-0.30\min(r_i,r_j)" />
              <p>
                按单站四窗中任一窗能接收的测点并集计算间距核验半径。相邻圆可留空、相切或轻微相交，重叠深度不超过较小半径的
                30%。等大圆的最小站距为直径的
                85%。这是规划假设，边界仍须严格满足。
              </p>
              <p>
                按地形和距离计算实际链路，先尽量扩大四窗持续覆盖，再减少站数。同等面积和数量下，优先保留额外损失
                3 dB
                后仍能覆盖更多测点的组合。等效圆不能用于判断交界处是否达标。
              </p>
              <h3>天基过境与机动补缺</h3>
              <p>
                地面站选定后，天基按 1995 MHz
                新增的面积和时长选择轨道，同一地点和时刻只算一次。仅在过境时有效的网格仍需机动补缺。
              </p>
              <p>
                {a.optimization.packing.locked != null &&
                  "先锁定全部有独立覆盖的地面站，核验能否加站，再搜索剩余缺口。起降点设在符合条件的地面站或距站 400 m 内的可达场地，每站最多保障一条航线。"}
                每架无人机固定一个频窗，可由多机协同补足不同频窗或接续同一频窗。逐一检查
                12 个巡航位置，航线中心至少相距 350
                m。按所补频窗分摊缺口面积，必要时提高机载门限，区外 4 km
                评估带内各航线的持续接收面积之和最多为区内持续增量的两倍。
              </p>
              <p>
                每条航线平均至少补足选区面积的 0.4% 或 0.35
                km²，取较小值。先扩大四窗持续覆盖，再精简航线。单机连续在空仅用于比较空间接收条件。实际值守需复核空域、障碍物、天气、换电与交接。限时求解结果只适用于当前候选集。
              </p>
            </>
          ) : (
            <>
              <h3>站数与覆盖</h3>
              <Formula s="\max A=\sum_i a_i y_i,\qquad \min N=\sum_g x_g+\sum_u x_u\quad(A\ge A^*)" />
              <p>
                先求可持续覆盖的最大面积，再在保持面积的前提下减少地面站与无人机总数。同等数量下比较重复接收、区外覆盖和施工成本。每个测点的四个频窗均须有接收路径。空中候选以地面可保障至少两窗的缺口为目标，每条航线只接收一窗，须在
                12 个巡航位置均有效。
              </p>
              <p>
                航线平均至少补足选区面积的 0.4% 或 0.35
                km²，取较小值。距边界不足{" "}
                {Math.min(0.5, (a.boundary.setback ?? 0) / 2).toFixed(2)} km
                的位置不计补盲收益。区外按 4 km
                宽评估带单独复核。轨道按同一地点、同一时刻新增的接收面积去重，再比较所需星数。
              </p>
            </>
          )}
        </>
      ) : (
        a.boundary && (
          <>
            <h3>区外覆盖与补盲</h3>
            {a.boundary.setback != null ? (
              <>
                <p>
                  站址向选区内退让 {a.boundary.setback.toFixed(2)}{" "}
                  km，按选区面积与周长之比的 0.6 倍计算，上限 1.8
                  km。窄地带允许留空。边界外 {a.boundary.width} km
                  单独取样，带外未评估。
                </p>
                <Formula s="W=0.75A_{\rm all}+0.0625\sum_{j=1}^{4}A_j" />
                <Formula s="U=\Delta W_{\rm in}-0.35\Delta W_{\rm out}-0.08 W_{\rm site,out}-0.01D-H" />
                <p>
                  比较保留、换址、定向接收和撤站。D 为重复接收面积，H
                  为按成本折算的最低收益。优先保留净收益高的配置。有可用站时保留一座基础站，额外站点净收益不足可撤掉。系数为规划假设，不设覆盖率下限。
                </p>
              </>
            ) : (
              <p>
                本记录按生成时的选址规则保留初选覆盖，在边界外{" "}
                {a.boundary.width} km 内比较外溢。
              </p>
            )}
            <Formula s="L_{\theta}=\min\{20,12(\Delta\theta/90^\circ)^2\}\;\mathrm{dB}" />
            <p>
              可选的定向天线按 90° 水平半功率宽度模拟，每 30°
              比较一个朝向。峰值增益保持原值，按偏离主轴的夹角扣减增益。方向图为规划假设，须用实际天线复核。
            </p>
            <p>
              地面站确定后，再对站间空缺试算单、双航线组合。
              {a.boundary.setback
                ? "距边界小于内退距离的一半（最多 0.5 km）的补盲不计入选线收益。每条航线平均至少新增选区的 0.4% 或 0.35 km²，取较小值。"
                : "每条航线平均至少新增选区的 0.2% 或 0.25 km²，取较小值。"}
              区外各窗新增面积之和不得超过区内计入收益的四窗增量两倍。每条航线只接收一个频窗。
            </p>
          </>
        )
      )}
      <h3>三类节点</h3>
      <p>
        地面参考 ESMW 级 18 GHz 选件与并行通道，馈损 2 dB。骨干站挂高 40
        m，常规站 15 m。空中按 SP145 单频窗和 M350
        级机型，参考高度为航路最高地表加 65 m，巡航半径 150 m。
        {a.mission?.singleAircraft &&
          "每条航线按一架连续巡航估算，仅评价空间接收条件。"}
      </p>
      <p>
        天基按共享低轨接收资源估算，仅补充 1995 MHz 窄带采集。选取 600 或 1200
        km 圆轨道，最低仰角 15°，假设 G/T 为 −4.9
        dB/K，按相对历元推演。未接入实际星历，过境不作为常驻覆盖。
      </p>
      <h3>选址和成本</h3>
      <p>
        常规站坡度不超过 20%，距道路 12 m 至 1.2 km。邻域高差达到 80 / 160 m
        时限近路 350 / 200 m，后者坡度上限 12%。高差达到 320 m
        排除。步行候选只作勘察备选。站址和航线距已识别水域至少 50
        m，水面仍计入选区。
      </p>
      <p>
        常规站与骨干站基础成本为 100 和 150 分，另计道路、坡度和高差。无人机每架
        200
        分，另计起降点条件。成本分仅用于比较方案。限时求解只对本次候选和测点有效，未计入设备故障、天气停飞和采样间隔内的瞬时变化。
      </p>
      <p>
        资料依据见本机 README。传播模型参考 ITU-R P.525、P.526。底图 ©
        OpenStreetMap contributors、Copernicus DEM、Natural Earth。
      </p>
    </article>
  );
}

export function SiteInfo({
  a,
  n,
  t,
  circles,
  selected,
  percent,
  onBack,
  compare,
  onBand,
  jump,
}: {
  a: Plan;
  n: Site;
  circles: boolean;
  selected: number;
  percent: number;
  onBack: () => void;
  compare?: () => void;
  onBand: (k: number) => void;
  t: number;
  jump: (tick: number) => void;
}) {
  return (
    <>
      <button className="return-network" onClick={onBack}>
        返回全网
      </button>
      <div className="readout">{fmt(position(n, t))}</div>
      <div className="values">
        <span>
          可采集面积<b>{areaText((percent * a.area) / 100)} km²</b>
        </span>
        {circles ? (
          <span title="按选区内可采集面积换算">
            等面积圆半径
            <b>
              {Math.sqrt((percent * a.area) / (100 * Math.PI)).toFixed(2)} km
            </b>
          </span>
        ) : (
          <span>
            占选区<b>{pct(percent)}</b>
          </span>
        )}
      </div>
      {a.collection && circles && (
        <div className="line">
          {windowLabel(a, selected)}
          <b>
            直径{" "}
            {(2 * Math.sqrt((percent * a.area) / (100 * Math.PI))).toFixed(2)}{" "}
            km
          </b>
        </div>
      )}
      {n.groundLoss != null && (
        <div className="line">
          地面独立贡献<b>{areaText(n.groundLoss)} km²</b>
        </div>
      )}
      {n.lossArea != null && (
        <div className="line">
          {n.groundLoss != null ? "巡航在位时撤除损失" : "撤除后少覆盖"}
          <b>{areaText(n.lossArea)} km²</b>
        </div>
      )}
      {n.kind === "ground" ? (
        <>
          {n.boundaryDistance != null && (
            <div className="line">
              距选区边界<b>{n.boundaryDistance.toFixed(2)} km</b>
            </div>
          )}
          {n.radiusLimit != null && (
            <div className="line">
              接收半径上限<b>{n.radiusLimit.toFixed(3)} km</b>
            </div>
          )}
          {n.packingRadius != null && (
            <div className="line">
              间距核验半径<b>{n.packingRadius.toFixed(3)} km</b>
            </div>
          )}
          {n.thresholdRise && (
            <details>
              <summary>本站接收门限</summary>
              {[0, 2, 3, 1].map((i) => (
                <div className="line" key={i}>
                  {windowLabel(a, i)}
                  <b>{(a.limits[i] + n.thresholdRise![i]).toFixed(1)} dBm</b>
                </div>
              ))}
            </details>
          )}
          <p>
            {n.azimuth != null && (
              <>定向接收，主轴方位 {n.azimuth}°（正北顺时针）。</>
            )}
            地面海拔 {n.elev} m，天线高 {n.height} m。距已知道路约{" "}
            {n.road.toFixed(2)} km。
            {n.upgraded && "该位置由 15 m 常规站候选升为 40 m 骨干站。"}
            {n.lossArea == null && n.unique !== undefined && (
              <>
                去除该站后，地面网在 {pct(n.unique)}{" "}
                的区域会失去至少一条原本采集链路。
              </>
            )}
          </p>
          {n.accessEnd && (
            <p className="warning">
              山地步行通道为估计值。须核实道路接入、供电和回传。{" "}
            </p>
          )}
          {n.slope != null && (
            <div className="line">
              坡度 / 周边高差
              <b>
                {n.slope}% / {n.relief} m
              </b>
            </div>
          )}
          {a.collection && (
            <>
              <div className="line">
                主值守<b>{primaryNames(n)}</b>
              </div>
              <h4>{circles ? "单站等效半径" : "各频窗区内覆盖"}</h4>
              {[0, 2, 3, 1].map((i) => {
                const w = receiverArea(a, n, t, i, 0);
                return (
                  <button
                    className="line jump"
                    key={i}
                    onClick={() => onBand(i)}
                  >
                    {windowLabel(a, i)}
                    <b>
                      {w > 0
                        ? circles
                          ? Math.sqrt((w * a.area) / Math.PI).toFixed(2) + " km"
                          : areaText(w * a.area) + " km²"
                        : "未覆盖"}
                    </b>
                  </button>
                );
              })}
            </>
          )}
        </>
      ) : n.kind === "sat" ? (
        <>
          {compare && (
            <button className="sat-inspect" onClick={compare}>
              查看本次过境 <ChevronRight />
            </button>
          )}
          <p>
            轨道高度 {n.alt / 1000} km。
            {percent > 0
              ? "当前处于有效采集时段。"
              : "当前无覆盖，选择过境窗口查看。"}
          </p>
          <div className="line">
            倾角 / 升交点经度
            <b>
              {n.orb?.inc.toFixed(1)}° / {n.orb?.node.toFixed(1)}°
            </b>
          </div>
          <div className="line">
            初始相位<b>{n.orb?.phase.toFixed(2)}°</b>
          </div>
          <div className="line">
            最长无有效过境时长<b>{duration(n.gap)}</b>
          </div>
          <h4>有效过境 · {n.windows.length} 次</h4>
          {n.windows.map(([x, y]) => (
            <button
              className="line jump"
              onClick={() => jump(Math.floor((x + y) / 20))}
              key={x}
            >
              {stamp(x, !!a.mission)} –{" "}
              {stamp(y, !!a.mission).replace(/^第\d天 /, "")}
              <ChevronRight size={14} />
            </button>
          ))}
        </>
      ) : (
        <>
          {n.baseId && (
            <>
              <div className="line">
                保障地面站<b>{n.baseId}</b>
              </div>
              <h4>补缺原因与面积</h4>
              {Object.entries(n.gapReasons ?? {}).map(([reason, area]) => (
                <div className="line" key={reason}>
                  {reason}
                  <b>{areaText(area)} km²</b>
                </div>
              ))}
              <p>
                按撤除此航线后失去的四窗覆盖统计。多机协作时同一网格可能依赖多架飞机。
              </p>
            </>
          )}
          {n.flightRise != null && (
            <div className="line">
              机载门限增量<b>{n.flightRise.toFixed(1)} dB</b>
            </div>
          )}
          {n.launch && (
            <>
              <div className="line">
                陆地起降点<b>{fmt(n.launch)}</b>
              </div>
              <div className="line">
                距巡航起点<b>{n.launchDistance} km</b>
              </div>
            </>
          )}
          <p>
            航线半径 150 m，高于路线最高点 {n.height} m，巡航海拔 {n.alt} m。
            {n.band != null && (
              <>
                {n.window != null ? windowNames[n.window] : labels[n.band]}{" "}
                补盲。
                {a.mission?.singleAircraft
                  ? "单机连续巡航。"
                  : "历史配置每条航线 " + (n.fleet ?? 2) + " 架。"}
              </>
            )}
          </p>
        </>
      )}
      <small>
        {circles
          ? "等效半径按选区内可采集面积折算，接收范围见覆盖轮廓。"
          : n.kind === "sat"
            ? "紫色为单星当前接收范围，含与地面和无人机重叠的区域。"
            : "深色为接收范围，浅色边缘表示部分测点可接收。"}
        {n.kind === "sat" && circles && "圆心为天线指向中心。"}
      </small>
    </>
  );
}
export function CellInfo({
  a,
  i,
  k,
  t,
  jump,
}: {
  a: Plan;
  i: number;
  jump: (tick: number) => void;
  k: number;
  t: number;
}) {
  const frame = getFrame(a, t)[i];
  return (
    <>
      <div className="readout">{fmt(a.points[i])}</div>
      <div className="line">
        地表高程<b>{a.height[i]} m</b>
      </div>
      {a.siting && (
        <>
          <div className="line">
            地形与道路<b>{sitingLabels[a.siting.cells[i]]}</b>
          </div>
          <div className="line">
            无人机起降候选
            <b>{a.siting.launches[i] ? "符合筛选条件" : "受限"}</b>
          </div>
        </>
      )}
      <div className="line">
        最长采集空档<b>{duration(a.frames.gaps[k][i])}</b>
      </div>
      {a.frames.outages && (
        <div className="line">
          全周累计中断<b>{duration(a.frames.outages[k][i])}</b>
        </div>
      )}
      {a.frames.starts && a.frames.starts[k][i] >= 0 && (
        <button
          className="line jump"
          onClick={() => jump(a.frames.starts![k][i])}
        >
          跳至最长中断<b>{stamp(a.frames.starts[k][i] * 10)}</b>
        </button>
      )}
      {a.collection && (
        <>
          {a.practical && (
            <p>
              {a.optimization?.packing && a.practical.reasons[i] === 1
                ? "候选站可覆盖，受站距与组合选择限制"
                : outcomes[a.practical.reasons[i]]}
            </p>
          )}
          <div className="line">
            全周最低参考功率
            <b>
              {a.collection.requiredEirp[i] >= 300
                ? "无有效路径"
                : a.collection.requiredEirp[i].toFixed(1) + " dBm"}
            </b>
          </div>
          <div className="line">
            全周双站覆盖<b>{a.collection.dual[i] ? "具备" : "不足"}</b>
          </div>
          <h4>当前时刻 · {stamp(t * 10, true)}</h4>
          {a.profiles.map((p, j) => {
            const d = a.details[j]?.[i],
              limit =
                a.limits[j] +
                (d ? (a.nodes[d[0]]?.thresholdRise?.[j] ?? 0) : 0),
              ok = !!(frame & (1 << j));
            return (
              <details key={p.freq}>
                <summary>
                  {windowNames[j]}{" "}
                  <b className={ok ? "teal" : "red"}>
                    {ok ? "可采集" : "未覆盖"}
                  </b>
                </summary>
                <p>
                  带宽 {p.bw / 1000} kHz，地面门限 {limit.toFixed(1)} dBm。
                </p>
                {d && d[1] > -299 ? (
                  <p>
                    最弱测点 {d[3] + 1}，地面站 {a.nodes[d[0]].id} 距离{" "}
                    {d[2].toFixed(2)} km，接收功率 {(d[1] + limit).toFixed(1)}{" "}
                    dBm，余量 {d[1].toFixed(1)} dB。
                  </p>
                ) : (
                  <p>没有地面接收路径。</p>
                )}
              </details>
            );
          })}
        </>
      )}
    </>
  );
}

export function TerrainInfo({ p }: { p: XY }) {
  const [data, setData] = useState<{
    elevation: number | null;
    waterSource: string | null;
  }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    setData(undefined);
    setFailed(false);
    fetch(
      "/api/terrain-point?" +
        new URLSearchParams({ lon: String(p[0]), lat: String(p[1]) }),
      { signal: request.signal },
    )
      .then((response) => {
        if (!response.ok) throw Error("无可用地形");
        return response.json();
      })
      .then(setData)
      .catch(() => {
        if (!request.signal.aborted) setFailed(true);
      });
    return () => request.abort();
  }, [p]);
  return (
    <>
      <div className="readout">{fmt(p)}</div>
      {failed ? (
        <p>这个位置超出本地地形数据范围。</p>
      ) : !data ? (
        <p>读取本地高程中…</p>
      ) : (
        <>
          <div className="line">
            地表高程
            <b>
              {data.elevation == null
                ? "无高程数据"
                : Math.round(data.elevation) + " m"}
            </b>
          </div>
          <div className="line">
            水域判定<b>{data.waterSource ?? "未识别为水域"}</b>
          </div>
          <p>
            高程使用 Copernicus
            地表数据。水域判定与部署筛查使用同一套数据，岸线和河宽仍受地图精度限制。
          </p>
        </>
      )}
    </>
  );
}
