// The example dashboard, in the font it ships: `nsh run example`.
import { mount, setTheme } from "nsh";
import { Dashboard } from "./Dashboard";
import Geist from "./fonts/Geist-Variable.woff2";

setTheme({ cssVars: { theme: { "font-sans": `${Geist}, system-ui` } } });

mount(() => <Dashboard fontFamily={Geist} />);
