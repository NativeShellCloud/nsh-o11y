// The example dashboard with the Rust backend: `nsh run perf`. Its Large series tab goes up to 50 million samples.
// In the system's font: an app can only ship files of its own directory, and the example's font is in the example's.
import "./register";
import { mount } from "nsh";
import { Dashboard } from "../example/Dashboard";

mount(() => <Dashboard />);
