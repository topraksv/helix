/** What the family's shared screens draw that is this app's own: a value changes here, never in a kit file. */

import BellRing from "lucide-react-native/icons/bell-ring";
import ChartPie from "lucide-react-native/icons/chart-pie";
import Landmark from "lucide-react-native/icons/landmark";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Table2 from "lucide-react-native/icons/table-2";
import WalletCards from "lucide-react-native/icons/wallet-cards";
import type { LucideIcon } from "lucide-react-native";

import { tr } from "../i18n/tr";
import type { TabMotion } from "../kit/ui/tab-bar";

/** The tabs before Settings, which every app ends on. One that `startsOver` is left at its first page, not at the one last read. */
export const TABS: readonly { name: string; title: string; Icon: LucideIcon; moves: TabMotion; startsOver?: boolean }[] = [
  { name: "index", title: tr.tabs.dashboard, Icon: ChartPie, moves: "turn" },
  { name: "cash-flow", title: tr.tabs.cashflow, Icon: WalletCards, moves: "deal", startsOver: true },
  { name: "subscriptions", title: tr.tabs.subscriptions, Icon: RefreshCw, moves: "turn" },
  { name: "investments", title: tr.tabs.investments, Icon: Landmark, moves: "rise" },
];

/** The picture under the sign-in greeting, the first one lit: an entry, the ledger it lands in, and what the app then watches. */
export const JOURNEY: readonly { Icon: LucideIcon; label: string }[] = [
  { Icon: WalletCards, label: tr.auth.journeyEntry },
  { Icon: Table2, label: tr.auth.journeyLedger },
  { Icon: BellRing, label: tr.auth.journeyTrack },
];
