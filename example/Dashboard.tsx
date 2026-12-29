import { List, colorScheme, computed, setColorScheme, signal, Text, token, View, windowSize, type JSX, type TextStyle } from "nsh";
import {
  FlameGraph,
  Heatmap,
  HeatmapStore,
  SandwichView,
  LogStore,
  LogView,
  TimeSeriesChart,
  TraceModel,
  TraceWaterfall,
  TraceComparison,
  ServiceMap,
  createChartController,
  createChartSync,
  createTimeSeries,
  formatValue,
  nativeBackend,
  profileFromFolded,
  topFunctions,
  type Annotation,
  type LogEntry,
  type Span,
} from "nsh-o11y";
import { randomWalkChunks, requestLatencies, serviceMetrics } from "./data";
import { checkoutProfile, serviceLogs } from "./telemetry";

type Tab = "metrics" | "logs" | "traces" | "profiles" | "big";
const TABS: { id: Tab; label: string }[] = [
  { id: "metrics", label: "Metrics" },
  { id: "logs", label: "Logs" },
  { id: "traces", label: "Traces" },
  { id: "profiles", label: "Profiles" },
  { id: "big", label: "Large series" },
];

/** Text at one of the dashboard's sizes: 20 for the page, 15 for a panel, 13 for the rest. */
function Label(props: { children: string; size?: 12 | 13 | 15 | 17 | 20 | 22; strong?: boolean; muted?: boolean; bad?: boolean; style?: TextStyle; testID?: string }) {
  const size = () => props.size ?? 13;
  return (
    <Text
      testID={props.testID}
      class={props.bad ? "text-destructive" : props.muted ? "text-muted-foreground" : "text-foreground"}
      style={{
        fontSize: size(),
        lineHeight: Math.round(size() * 1.45),
        fontWeight: props.strong ? (size() >= 20 ? 600 : 500) : 400,
        letterSpacing: size() >= 20 ? -0.4 : 0,
        ...props.style,
      }}
    >
      {props.children}
    </Text>
  );
}

function Button(props: { label: string; onPress: () => void; testID?: string }) {
  return (
    <View
      role="button"
      testID={props.testID}
      onPress={props.onPress}
      class="border border-border bg-background hover:bg-accent active:bg-accent"
      style={{ height: 32, paddingHorizontal: 12, borderRadius: 10, justifyContent: "center" }}
    >
      <Label strong>{props.label}</Label>
    </View>
  );
}

/** A small toggle in a panel's header: one look for every choice between views. */
function Segment(props: { label: string; active: boolean; onPress: () => void; testID?: string; role?: "tab" | "button" }) {
  return (
    <View
      role={props.role ?? "tab"}
      testID={props.testID}
      accessibilityState={{ selected: props.active }}
      onPress={props.onPress}
      class={`rounded-md px-2 py-0.5 ${props.active ? "bg-secondary" : "hover:bg-accent"}`}
    >
      <Text class={`text-xs ${props.active ? "text-foreground font-medium" : "text-muted-foreground"}`}>{props.label}</Text>
    </View>
  );
}

const CARD = "border border-border bg-card";

/** A card for one view. Panels in a row share it evenly, whatever their content measures. */
function Panel(props: { children: JSX.Element }) {
  return (
    <View class={CARD} style={{ flex: 1, flexBasis: 0, minWidth: 0, minHeight: 200, borderRadius: 14, padding: 16 }}>
      {props.children}
    </View>
  );
}

/** A panel's title with a line on what it shows. */
function Heading(props: { title: string; note: string }) {
  return (
    <View style={{ gap: 1, marginBottom: 8 }}>
      <Label size={15} strong>{props.title}</Label>
      <Label muted>{props.note}</Label>
    </View>
  );
}

type Metric = "traffic" | "errors" | "latency" | "cpu";

/** A headline number that picks the chart under it: what the newest point says, in red when it is past its limit. */
function MetricTab(props: { id: Metric; label: string; value: string; detail?: string; bad?: boolean; last?: boolean; tight?: boolean; selected: boolean; onPress: () => void }) {
  return (
    <View
      role="tab"
      testID={`metric-${props.id}`}
      accessibilityLabel={`${props.label}: ${props.value}`}
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      class={`border-border ${props.last ? "" : "border-r"} ${props.selected ? "" : "hover:bg-accent"}`}
      style={{ flex: 1, flexBasis: 0, minWidth: 0, paddingHorizontal: props.tight ? 12 : 16, paddingVertical: 12, gap: 2 }}
    >
      <Label muted>{props.label}</Label>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Label size={props.tight ? 17 : 22} strong bad={props.bad} style={{ fontVariant: ["tabular-nums"], numberOfLines: 1 }}>{props.value}</Label>
        {props.detail ? <Label size={12} muted style={{ fontVariant: ["tabular-nums"], numberOfLines: 1 }}>{props.detail}</Label> : null}
      </View>
      {props.selected ? <View class="bg-primary" style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 2 }} /> : null}
    </View>
  );
}

/**
 * Sizes for the big chart. NSH caps the JS heap at 256 MB, so ten million samples (160 MB of times and
 * values, more while arrays grow) only fit with the Rust backend, which keeps them out of JS.
 */
const sizes = () => (nativeBackend() ? [100_000, 1_000_000, 10_000_000, 50_000_000] : [100_000, 1_000_000, 2_000_000]);

/** The limits the headline numbers turn red past: p99 in ms, failed requests in percent. */
const SLO = 250;
const ERROR_LIMIT = 1;

/** The failed span deepest in the trace: where the failure started. */
function deepestFailure(spans: Span[]): Span | null {
  const m = new TraceModel(spans);
  let worst: Span | null = null;
  for (const s of spans) if (s.status === "error" && (!worst || m.depth(s) > m.depth(worst))) worst = s;
  return worst;
}

/** A failure, everywhere on the page. */
const ERROR_COLOR = "#e34948";

/** p50, p95, p99: one quantity at three depths, so one hue at three strengths, the tail the strongest. */
const percentileColors = () => (colorScheme() === "dark" ? ["#3d5f9f", "#6f9af0", "#b9d0ff"] : ["#8fb0ee", "#4d7de0", "#1f4391"]);

/** The dashboard. `fontFamily` is for the charts: the text around them takes the theme's font. */
export function Dashboard(props: { fontFamily?: string } = {}) {
  const FONT = props.fontFamily;
  // ---- Live service metrics, one point a second, the last 5 minutes shown. A point is the mean of ten readings, as a
  // metrics backend's scrape is: drawn one by one, several readings share each pixel column and the lines look ragged.
  const STEP = 1000;
  const READINGS = 10;
  const WINDOW = 300_000;
  const traffic = createTimeSeries({ series: 1, maxPoints: 60_000 });
  const errors = createTimeSeries({ series: 1, maxPoints: 60_000 });
  const latency = createTimeSeries({ series: 3, maxPoints: 60_000 });
  const cpu = createTimeSeries({ series: 4, maxPoints: 60_000 });
  // Start with 5 minutes of history: a deploy, and an incident a minute later, as the annotations say.
  const start = Date.now();
  const incident: [number, number] = [start - 120_000, start - 95_000];
  const metrics = serviceMetrics(7, [incident]);
  const annotations = signal<Annotation[]>([]);
  let t = start - WINDOW;
  let last = metrics.next(t);
  // Each request's latency, for the heatmap: 3 s columns, 5 ms to 5 s in 32 log-spaced buckets.
  const latencyHeat = new HeatmapStore({ step: 3000, min: 5, max: 5000, buckets: 32, maxColumns: 600 });
  const metric = signal<Metric>("latency");
  const observe = requestLatencies(20);
  const push = (time: number) => {
    const sum = { rate: 0, errors: 0, p50: 0, p95: 0, p99: 0, cpu: last.cpu.map(() => 0) };
    for (let i = 0; i < READINGS; i++) {
      const at = time + (i * STEP) / READINGS;
      const m = metrics.next(at);
      latencyHeat.add(at, observe(m, m.errors / m.rate));
      for (const k of ["rate", "errors", "p50", "p95", "p99"] as const) sum[k] += m[k] / READINGS;
      m.cpu.forEach((v, host) => (sum.cpu[host] += v / READINGS));
    }
    last = sum;
    traffic.append(time, [sum.rate]);
    errors.append(time, [(sum.errors / sum.rate) * 100]);
    latency.append(time, [sum.p50, sum.p95, sum.p99]);
    cpu.append(time, sum.cpu);
  };
  for (; t < start; t += STEP) push(t);
  // Logs from the same 5 minutes, and the traces they link to.
  const logSource = serviceLogs(11, [incident]);
  const logs = new LogStore({ maxEntries: 50_000 });
  const isError = (tr: { spans: Span[] }) => tr.spans.some((s) => s.status === "error");
  /** The newest failed requests, each with the span it failed in. */
  const failed = signal<{ traceId: string; root: Span; cause: Span }[]>([]);
  /** Marks the failed requests among `lines` on the latency heatmap, each linking to its trace, and lists them. */
  const collectFailures = (lines: LogEntry[]) => {
    let found = false;
    for (const id of new Set(lines.map((l) => l.traceId))) {
      const spans = id ? logSource.trace(id) : undefined;
      const root = spans?.find((s) => !s.parentId);
      if (!root || !isError({ spans: spans! })) continue;
      latencyHeat.addExemplar({ time: root.start, value: root.duration, id: id!, error: true, attributes: { route: root.name } });
      found = true;
    }
    if (!found) return;
    failed.set(
      logSource
        .recent(500)
        .filter(isError)
        .slice(0, 20)
        .map((tr) => ({ traceId: tr.traceId, root: tr.spans.find((s) => !s.parentId) ?? tr.spans[0], cause: deepestFailure(tr.spans)! })),
    );
  };
  {
    const history = logSource.next(start - WINDOW, start);
    logs.append(history);
    collectFailures(history);
  }
  let logT = start;
  annotations.set([
    { time: start - 200_000, label: "deploy v2.14" },
    { time: incident[0], end: incident[1], label: "incident #812", color: ERROR_COLOR },
  ]);
  const live = signal(true);
  const now = signal(last);
  const timer = setInterval(() => {
    if (!live()) return;
    const at = Date.now();
    // After a sleep or a long pause, catch up on the window shown only: the samples of hours, made in one call,
    // run into NSH's limit of 2 s per call into JS.
    t = Math.max(t, at - WINDOW);
    logT = Math.max(logT, at - WINDOW);
    // Whole seconds only: a point's readings are all in the past.
    for (; t + STEP <= at; t += STEP) push(t);
    now.set(last);
    const lines = logSource.next(logT, at);
    logT = at;
    if (lines.length) {
      logs.append(lines);
      collectFailures(lines);
    }
  }, 500);
  void timer;

  // ---- Traces: the newest ones the logs link to, one open in the waterfall.
  const tab = signal<Tab>("metrics");
  const errorsOnly = signal(false);
  /** The service picked on the map: the list shows only traces through it. */
  const through = signal<string | null>(null);
  const passes = (tr: { spans: Span[] }, service: string) => tr.spans.some((s) => s.service === service);
  /** The newest 40 traces, or the newest 40 that failed, through the service picked on the map if one is. */
  const recentTraces = () => {
    const service = through();
    if (!service && !errorsOnly()) return logSource.recent(40);
    return logSource
      .recent(500)
      .filter((tr) => (!errorsOnly() || isError(tr)) && (!service || passes(tr, service)))
      .slice(0, 40);
  };
  const traceList = signal(recentTraces());
  const refreshTraces = () => traceList.set(recentTraces());
  const traceId = signal<string | null>(null);
  const span = signal<Span | null>(null);
  /** Opens a trace with its deepest failed span selected (scrolled to), as a trace view jumps to the failure. */
  const showTrace = (id: string) => {
    const spans = logSource.trace(id) ?? [];
    traceId.set(id);
    span.set(deepestFailure(spans));
  };
  const openTrace = (id: string) => {
    refreshTraces();
    showTrace(id);
    tab.set("traces");
  };
  {
    const first = logSource.recent(500).find(isError) ?? traceList()[0];
    if (first) showTrace(first.traceId);
  }
  const trace = computed(() => {
    const id = traceId();
    const spans = id ? logSource.trace(id) : undefined;
    return spans ? new TraceModel(spans) : null;
  });
  // Comparing: the open trace next to the newest one of the same endpoint that did not fail.
  const comparing = signal(false);
  // The service map: the newest 500 traces, taken when it opens (and again when the list refreshes).
  const mapping = signal(false);
  const mapTraces = signal<Span[][]>([]);
  const showMap = () => {
    mapTraces.set(logSource.recent(500).map((tr) => tr.spans));
    mapping.set(true);
  };
  const healthy = computed(() => {
    const id = traceId();
    const route = trace()?.roots[0]?.name;
    return logSource.recent(500).find((tr) => tr.traceId !== id && tr.spans.every((s) => s.status !== "error") && tr.spans.some((s) => !s.parentId && s.name === route));
  });

  // ---- CPU profiles are built when the Profiles tab first needs them.
  let currentProfile: ReturnType<typeof profileFromFolded> | undefined;
  const profile = () => (currentProfile ??= profileFromFolded(checkoutProfile()));
  let topEntries: ReturnType<typeof topFunctions> | undefined;
  const top = () => (topEntries ??= topFunctions(profile(), 14));
  const highlight = signal("");
  // The release before, for a diff: made the first time it is asked for.
  const compare = signal(false);
  // The sandwich view: the function picked in the table (or the top one), its callers and callees.
  const sandwich = signal(false);
  let baselineProfile: ReturnType<typeof profileFromFolded> | undefined;
  const baseline = () => (baselineProfile ??= profileFromFolded(checkoutProfile(4, 20_000, "v2.13")));

  // ---- A big one: the random walk, at a size picked below.
  const size = signal<number>(1_000_000);
  const big = createTimeSeries({ series: 1 });
  const loading = signal(false);
  let loadId = 0;
  /** Builds the walk in chunks, one turn of the event loop apart: the chart fills in as they come. */
  const loadBig = async (n: number) => {
    const id = ++loadId;
    size.set(n);
    loading.set(true);
    big.clear();
    await randomWalkChunks(n, (x, y) => {
      if (id === loadId) big.append(x, [y]);
    });
    if (id === loadId) loading.set(false);
  };
  const openBig = () => {
    if (loadId === 0) requestAnimationFrame(() => void loadBig(size()));
  };
  const bigChart = createChartController();

  const sync = createChartSync();
  const zoomed = signal(false);
  const onRangeChange = (range: [number, number] | null) => zoomed.set(range !== null);
  const stats = signal("");
  big.subscribe(() => stats.set(`${big.length().toLocaleString()} samples`));

  const wide = () => windowSize().width >= 900;
  /** Too narrow for four large numbers, or for a list of three columns beside the heatmap. */
  const tight = () => windowSize().width < 700;
  const errorRate = () => (now().errors / now().rate) * 100;
  const cpuMean = () => now().cpu.reduce((a, b) => a + b, 0) / now().cpu.length;

  const logsPage = () => (
    <Panel>
      <LogView
        testID="logs"
        title="Logs"
        fontFamily={FONT}
        data={logs}
        window={WINDOW}
        onTraceClick={(id) => openTrace(id)}
        style={{ flex: 1 }}
      />
    </Panel>
  );

  const tracesPage = () => (
    <View style={{ flex: 1, flexDirection: "row", gap: 16 }}>
      <View class={`${CARD} py-3`} style={{ width: 300, borderRadius: 14 }}>
        <View class="flex-row items-center" style={{ paddingHorizontal: 16, paddingBottom: 8, gap: 8 }}>
          <Text class="text-sm font-medium text-foreground" style={{ flex: 1 }}>
            Recent traces
          </Text>
          {through() ? (
            <View
              role="button"
              testID="through-clear"
              accessibilityLabel={`Through ${through()}: clear`}
              onPress={() => {
                through.set(null);
                refreshTraces();
              }}
              class="rounded-md border border-border px-2 py-0.5 hover:bg-accent"
            >
              <Text class="text-xs text-foreground">{`${through()} ✕`}</Text>
            </View>
          ) : null}
          <View
            role="checkbox"
            testID="errors-only"
            accessibilityState={{ checked: errorsOnly() }}
            onPress={() => {
              errorsOnly.update((v) => !v);
              refreshTraces();
            }}
            class={`rounded-md border px-2 py-0.5 ${errorsOnly() ? "border-destructive" : "border-border hover:bg-accent"}`}
            style={{ flexDirection: "row", alignItems: "center", gap: 5 }}
          >
            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: ERROR_COLOR }} />
            <Text class="text-xs text-foreground">Errors only</Text>
          </View>
        </View>
        <List each={traceList()} keyExtractor={(tr) => tr.traceId} style={{ flex: 1 }} testID="trace-list">
          {(tr, i) => {
            const root = () => tr().spans.find((s) => !s.parentId) ?? tr().spans[0];
            const bad = () => tr().spans.some((s) => s.status === "error");
            return (
              <View
                role="button"
                testID={`trace-${i()}`}
                accessibilityState={{ selected: traceId() === tr().traceId }}
                onPress={() => {
                  mapping.set(false);
                  showTrace(tr().traceId);
                }}
                class={`px-4 py-1.5 ${traceId() === tr().traceId ? "bg-accent" : "hover:bg-accent"}`}
                style={{ gap: 1 }}
              >
                <View class="flex-row items-center" style={{ gap: 6 }}>
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: bad() ? ERROR_COLOR : token("border") }} />
                  <Text class="text-xs text-foreground" style={{ flex: 1, numberOfLines: 1 }}>
                    {root().name}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={{ fontVariant: ["tabular-nums"] }}>
                    {formatValue(root().duration, "ms")}
                  </Text>
                </View>
                <Text class="font-mono text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {`${tr().traceId.slice(0, 16)} · ${tr().spans.length} spans`}
                </Text>
              </View>
            );
          }}
        </List>
      </View>
      <View style={{ flex: 1, gap: 16 }}>
        <Panel>
          <View class="flex-row items-center" style={{ gap: 6, marginBottom: 6 }}>
            <Text class="text-sm font-medium text-foreground" style={{ flex: 1 }}>
              {mapping() ? `Services in the last ${mapTraces().length} traces` : traceId() ? `Trace ${traceId()!.slice(0, 16)}…` : "Trace"}
            </Text>
            <Segment
              label="Waterfall"
              active={!comparing() && !mapping()}
              onPress={() => {
                comparing.set(false);
                mapping.set(false);
              }}
              testID="trace-waterfall"
            />
            <Segment
              label="Compare with a healthy one"
              active={comparing() && !mapping()}
              onPress={() => {
                comparing.set(true);
                mapping.set(false);
              }}
              testID="trace-compare"
            />
            <Segment label="Service map" active={mapping()} onPress={showMap} testID="trace-map" />
          </View>
          {mapping() ? (
            <ServiceMap
              testID="service-map"
              fontFamily={FONT}
              traces={mapTraces()}
              selected={through()}
              onSelectedChange={({ selected }) => {
                through.set(selected);
                refreshTraces();
              }}
              style={{ flex: 1 }}
            />
          ) : trace() && comparing() && healthy() ? (
            <TraceComparison
              testID="comparison"
              fontFamily={FONT}
              a={healthy()!.spans}
              b={trace()!}
              aLabel={`healthy ${healthy()!.traceId.slice(0, 8)}`}
              bLabel={`this trace ${traceId()!.slice(0, 8)}`}
              onSelect={(row) => {
                if (row.b) {
                  comparing.set(false);
                  span.set(row.b);
                }
              }}
              style={{ flex: 1 }}
            />
          ) : trace() ? (
            <TraceWaterfall testID="waterfall" fontFamily={FONT} spans={trace()!} selected={span()?.spanId ?? null} onSelect={(s) => span.set(s)} style={{ flex: 1 }} />
          ) : (
            <Text class="text-sm text-muted-foreground">No trace selected</Text>
          )}
        </Panel>
        <View class={CARD} style={{ height: 170, gap: 3, borderRadius: 14, padding: 16 }} testID="span-details">
          {span() ? (
            <View style={{ gap: 3 }}>
              <Text class="text-sm font-medium text-foreground">{`${span()!.name} · ${span()!.service}`}</Text>
              <Text class="text-xs text-muted-foreground">
                {`${formatValue(span()!.duration, "ms")} · ${span()!.kind ?? "internal"} · ${span()!.status ?? "unset"} · span ${span()!.spanId}`}
              </Text>
              <Each of={Object.entries(span()!.attributes ?? {})}>
                {(kv) => (
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <Text class="font-mono text-xs text-muted-foreground" style={{ width: 160 }}>
                      {kv()[0]}
                    </Text>
                    <Text class="font-mono text-xs text-foreground" style={{ flex: 1 }}>
                      {String(kv()[1])}
                    </Text>
                  </View>
                )}
              </Each>
              <Each of={span()!.events ?? []}>
                {(ev) => (
                  <View style={{ flexDirection: "row", gap: 8 }} testID="span-event">
                    <Text class={`font-mono text-xs ${/exception|error|fail/i.test(ev().name) ? "text-destructive" : "text-muted-foreground"}`} style={{ width: 160 }}>
                      {`◆ ${ev().name} +${formatValue(ev().time - span()!.start, "ms")}`}
                    </Text>
                    <Text class="font-mono text-xs text-foreground" style={{ flex: 1, numberOfLines: 1 }}>
                      {Object.entries(ev().attributes ?? {}).map(([k, v]) => `${k}=${v}`).join("  ")}
                    </Text>
                  </View>
                )}
              </Each>
            </View>
          ) : (
            <Text class="text-sm text-muted-foreground">Select a span to see its attributes</Text>
          )}
        </View>
      </View>
    </View>
  );

  const profilesPage = () => (
    <View style={{ flex: 1, flexDirection: wide() ? "row" : "column", gap: 16 }}>
      <Panel>
        <View class="flex-row items-center" style={{ gap: 8, marginBottom: 6 }}>
          <Text class="text-sm font-medium text-foreground" style={{ flex: 1 }}>
            {`CPU profile · v2.14 · ${profile().value.toLocaleString()} samples`}
          </Text>
          <Segment role="button" label="Flame graph" active={!sandwich()} onPress={() => sandwich.set(false)} testID="view-flame" />
          <Segment role="button" label="Sandwich" active={sandwich()} onPress={() => sandwich.set(true)} testID="view-sandwich" />
          {sandwich() ? null : <View class="bg-border" style={{ width: 1, height: 14 }} />}
          {sandwich() ? null : (
            <Segment
              role="button"
              label="Compare with v2.13"
              active={compare()}
              onPress={() => compare.update((v) => !v)}
              testID="compare"
            />
          )}
        </View>
        {sandwich() ? (
          <SandwichView testID="sandwich" fontFamily={FONT} profile={profile()} fn={highlight() || top()[0].name} rowHeight={22} style={{ flex: 1 }} />
        ) : (
          <FlameGraph
            testID="flame"
            fontFamily={FONT}
            profile={profile()}
            baseline={compare() ? baseline() : undefined}
            highlight={highlight()}
            rowHeight={22}
            style={{ flex: 1 }}
          />
        )}
      </Panel>
      <View class={CARD} style={{ width: wide() ? 340 : undefined, gap: 2, borderRadius: 14, padding: 16 }}>
        <View class="flex-row" style={{ gap: 8, marginBottom: 4 }}>
          <Text class="text-sm font-medium text-foreground" style={{ flex: 1 }}>
            Top functions
          </Text>
          <Text class="text-xs text-muted-foreground" style={{ width: 52, textAlign: "right" }}>
            self
          </Text>
          <Text class="text-xs text-muted-foreground" style={{ width: 52, textAlign: "right" }}>
            total
          </Text>
        </View>
        <Each of={top()}>
          {(f, i) => (
            <View
              role="button"
              testID={`top-${i()}`}
              accessibilityState={{ selected: highlight() === f().name }}
              onPress={() => highlight.set(!sandwich() && highlight() === f().name ? "" : f().name)}
              class={`rounded px-1 py-1 ${highlight() === f().name ? "bg-accent" : "hover:bg-accent"}`}
              style={{ flexDirection: "row", gap: 8, alignItems: "center" }}
            >
              <Text class="font-mono text-xs text-foreground" style={{ flex: 1, numberOfLines: 1, textOverflow: "ellipsis-start" }}>
                {f().name}
              </Text>
              <Text class="text-xs text-foreground" style={{ width: 52, textAlign: "right", fontVariant: ["tabular-nums"] }}>
                {`${((f().self / profile().value) * 100).toFixed(1)}%`}
              </Text>
              <Text class="text-xs text-muted-foreground" style={{ width: 52, textAlign: "right", fontVariant: ["tabular-nums"] }}>
                {`${((f().total / profile().value) * 100).toFixed(1)}%`}
              </Text>
            </View>
          )}
        </Each>
      </View>
    </View>
  );

  /** The chart of the metric picked above it. */
  const chart = () => {
    const common = { window: WINDOW, sync, onRangeChange, fontFamily: FONT, fontSize: 12, style: { flex: 1 } };
    switch (metric()) {
      case "traffic":
        return (
          <TimeSeriesChart
            testID="traffic"
            accessibilityLabel="Requests"
            data={traffic}
            series={[{ label: "requests", fill: 0.08, width: 1.5 }]}
            unit="reqps"
            softMin={0}
            legend={false}
            annotations={annotations()}
            {...common}
          />
        );
      case "errors":
        return (
          <TimeSeriesChart
            testID="errors"
            accessibilityLabel="Error rate"
            data={errors}
            series={[{ label: "errors", color: ERROR_COLOR, fill: 0.1, width: 1.5 }]}
            unit="percent"
            softMin={0}
            legend={false}
            thresholds={[{ value: ERROR_LIMIT, label: `limit ${ERROR_LIMIT}%`, color: token("muted-foreground") }]}
            annotations={annotations()}
            {...common}
          />
        );
      case "cpu":
        return (
          <TimeSeriesChart
            testID="cpu"
            accessibilityLabel="CPU by host"
            data={cpu}
            series={["web-1", "web-2", "web-3", "web-4"].map((label) => ({ label, width: 1.5 }))}
            unit="percent"
            yMin={0}
            yMax={100}
            annotations={annotations()}
            {...common}
          />
        );
      default:
        return (
          <TimeSeriesChart
            testID="latency"
            accessibilityLabel="Latency"
            data={latency}
            series={["p50", "p95", "p99"].map((label, i) => ({ label, width: i === 2 ? 2 : 1.5, color: percentileColors()[i] }))}
            unit="ms"
            softMin={0}
            thresholds={[{ value: SLO, label: `SLO ${SLO} ms`, color: token("muted-foreground") }]}
            annotations={annotations()}
            {...common}
          />
        );
    }
  };

  const metricsPage = () => (
    <View style={{ flex: 1, gap: 16 }}>
      <View class={CARD} style={{ flex: 58, flexBasis: 0, borderRadius: 14, overflow: "hidden" }}>
        <View role="tablist" accessibilityLabel="Metric" class="border-b border-border" style={{ flexDirection: "row" }}>
          <MetricTab
            id="traffic"
            label="Requests"
            value={formatValue(now().rate, "reqps")}
            tight={tight()}
            selected={metric() === "traffic"}
            onPress={() => metric.set("traffic")}
          />
          <MetricTab
            id="errors"
            label="Error rate"
            value={`${errorRate().toFixed(2)}%`}
            bad={errorRate() > ERROR_LIMIT}
            tight={tight()}
            selected={metric() === "errors"}
            onPress={() => metric.set("errors")}
          />
          <MetricTab
            id="latency"
            label="p99 latency"
            value={formatValue(now().p99, "ms")}
            detail={wide() ? `of ${SLO} ms` : undefined}
            bad={now().p99 > SLO}
            tight={tight()}
            selected={metric() === "latency"}
            onPress={() => metric.set("latency")}
          />
          <MetricTab
            id="cpu"
            label="CPU"
            value={`${cpuMean().toFixed(0)}%`}
            detail={wide() ? `peak ${Math.max(...now().cpu).toFixed(0)}%` : undefined}
            last
            tight={tight()}
            selected={metric() === "cpu"}
            onPress={() => metric.set("cpu")}
          />
        </View>
        <View style={{ flex: 1, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16 }}>{chart()}</View>
      </View>
      <View style={{ flex: 42, flexBasis: 0, flexDirection: "row", gap: 16 }}>
        <Panel>
          <Heading title="Latency distribution" note="Every request. Press a red mark to open its trace" />
          <Heatmap
            testID="heatmap"
            accessibilityLabel="Latency distribution"
            data={latencyHeat}
            unit="ms"
            window={WINDOW}
            sync={sync}
            percentiles={[]}
            legend={false}
            onExemplarClick={(ex) => openTrace(ex.id)}
            fontFamily={FONT}
            fontSize={12}
            style={{ flex: 1 }}
          />
        </Panel>
        <View class={CARD} style={{ flex: 1, flexBasis: 0, minWidth: 0, borderRadius: 14, overflow: "hidden" }}>
          <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
            <Heading title="Failed requests" note="The newest first, with the service that failed" />
          </View>
          <View class="border-b border-border" style={{ ...failedRow, height: 32 }}>
            {tight() ? null : <Label muted style={{ flex: 1 }}>Route</Label>}
            <Label muted style={tight() ? { flex: 1 } : { width: 96 }}>Failed in</Label>
            <Label muted style={{ width: 64, textAlign: "right" }}>Duration</Label>
          </View>
          <List
            each={failed()}
            keyExtractor={(f) => f.traceId}
            testID="failed-list"
            style={{ flex: 1 }}
            empty={<Label muted style={{ padding: 16 }}>No failed requests in the last 5 minutes</Label>}
          >
            {(f, i) => (
              <View
                role="button"
                testID={`failed-${i()}`}
                accessibilityLabel={`${f().root.name}, failed in ${f().cause.service}: open its trace`}
                onPress={() => openTrace(f().traceId)}
                class="border-b border-border hover:bg-accent"
                style={{ ...failedRow, height: 33 }}
              >
                {tight() ? null : <Label style={{ flex: 1, numberOfLines: 1 }}>{f().root.name}</Label>}
                <View style={{ ...(tight() ? { flex: 1 } : { width: 96 }), flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: ERROR_COLOR }} />
                  <Label style={{ flex: 1, numberOfLines: 1 }}>{f().cause.service}</Label>
                </View>
                <Label style={{ width: 64, textAlign: "right", fontVariant: ["tabular-nums"] }}>{formatValue(f().root.duration, "ms")}</Label>
              </View>
            )}
          </List>
        </View>
      </View>
    </View>
  );

  const bigPage = () => (
    <Panel>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
        <View style={{ flex: 1 }}>
          <Heading title="Random walk" note="Every spike stays visible, however many samples share a pixel" />
        </View>
        <Each of={sizes()}>
          {(n) => (
            <Segment
              role="button"
              label={n() >= 1e6 ? `${n() / 1e6}M` : `${n() / 1e3}k`}
              active={size() === n()}
              onPress={() => loadBig(n())}
              testID={`size-${n()}`}
            />
          )}
        </Each>
      </View>
      <TimeSeriesChart
        testID="big"
        accessibilityLabel="Random walk"
        data={big}
        series={[{ label: "value", width: 1.25 }]}
        unit="short"
        controller={bigChart}
        legend={false}
        fontFamily={FONT}
        fontSize={12}
        style={{ flex: 1 }}
      />
      <Label size={12} muted testID="stats" style={{ marginTop: 8 }}>
        {`${loading() ? `loading… ${big.length().toLocaleString()} samples` : stats()}, ${nativeBackend() ? "Rust" : "TypeScript"} backend`}
      </Label>
    </Panel>
  );

  return (
    <View class="bg-background" style={{ flex: 1, padding: 24, gap: 16 }}>
      <View class="flex-row flex-wrap items-center" style={{ gap: 10 }}>
        <Label size={20} strong>Checkout service</Label>
        <View
          class="border border-border"
          style={{ flexDirection: "row", alignItems: "center", gap: 6, height: 22, paddingHorizontal: 8, borderRadius: 11 }}
        >
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: live() ? "#16a34a" : token("muted-foreground") }} />
          <Label size={12} strong>{live() ? "Live" : "Paused"}</Label>
        </View>
        <View style={{ flex: 1 }} />
        {tab() === "metrics" && zoomed() ? (
          <Button
            label="Reset zoom"
            onPress={() => {
              sync.reset();
              zoomed.set(false);
            }}
            testID="reset"
          />
        ) : null}
        <View role="tablist" class="bg-muted" style={{ flexDirection: "row", height: 32, padding: 2, borderRadius: 10 }}>
          <Each of={TABS}>
            {(item) => (
              <View
                role="tab"
                testID={`tab-${item().id}`}
                accessibilityState={{ selected: tab() === item().id }}
                onPress={() => {
                  if (item().id === "traces") refreshTraces();
                  if (item().id === "big") openBig();
                  tab.set(item().id);
                }}
                class={tab() === item().id ? "bg-background" : ""}
                style={{
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  justifyContent: "center",
                  boxShadow: tab() === item().id ? "0 1px 2px rgba(0, 0, 0, 0.1)" : undefined,
                }}
              >
                <Label strong muted={tab() !== item().id}>{item().label}</Label>
              </View>
            )}
          </Each>
        </View>
        <Button label={live() ? "Pause" : "Resume"} onPress={() => live.update((v) => !v)} testID="live" />
        <Button
          label={colorScheme() === "dark" ? "Light" : "Dark"}
          onPress={() => setColorScheme(colorScheme() === "dark" ? "light" : "dark")}
          testID="scheme"
        />
      </View>
      {tab() === "logs" ? logsPage() : tab() === "traces" ? tracesPage() : tab() === "profiles" ? profilesPage() : tab() === "big" ? bigPage() : metricsPage()}
    </View>
  );
}

const failedRow = { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16 } as const;
