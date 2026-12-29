/** Two charts with one `ChartSync`, each with the time under its cursor above it: for `sync.test.tsx`. */
import { mount, signal, Text, View } from "nsh";
import { ChartSync, TimeSeriesChart } from "nsh-o11y";

const x = Array.from({ length: 600 }, (_, i) => 1_700_000_000_000 + i * 1000);
const ys = [x.map((_, i) => 50 + Math.sin(i / 25) * 20)];
const sync = new ChartSync();

function Synced(props: { id: string }) {
  const at = signal("none");
  return (
    <View style={{ flex: 1 }}>
      <Text testID={`${props.id}-at`}>{at()}</Text>
      <TimeSeriesChart
        testID={props.id} data={{ x, ys }} series={[{ label: "load" }]} sync={sync} style={{ flex: 1 }}
        onCursor={(c) => at.set(c ? String(c.time) : "none")}
      />
    </View>
  );
}

function App() {
  return (
    <View style={{ flex: 1, padding: 16, gap: 12 }}>
      <Synced id="first" />
      <Synced id="second" />
    </View>
  );
}

mount(App);
