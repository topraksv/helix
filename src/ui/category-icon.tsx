/**
 * Draws stored category glyphs and payment-source types as lucide icons. The
 * stored value never changes; only its drawing lives here. The set is closed
 * (written only from `suggestCategoryIcon`), with a fallback for old backups.
 */

import type { LucideIcon } from "lucide-react-native";
import ArrowDownLeft from "lucide-react-native/icons/arrow-down-left";
import Baby from "lucide-react-native/icons/baby";
import Banknote from "lucide-react-native/icons/banknote";
import Bitcoin from "lucide-react-native/icons/bitcoin";
import Bus from "lucide-react-native/icons/bus";
import CalendarClock from "lucide-react-native/icons/calendar-clock";
import ChartNoAxesCombined from "lucide-react-native/icons/chart-no-axes-combined";
import Clapperboard from "lucide-react-native/icons/clapperboard";
import Coins from "lucide-react-native/icons/coins";
import CreditCard from "lucide-react-native/icons/credit-card";
import Droplets from "lucide-react-native/icons/droplets";
import Dumbbell from "lucide-react-native/icons/dumbbell";
import Flame from "lucide-react-native/icons/flame";
import FolderOpen from "lucide-react-native/icons/folder-open";
import Fuel from "lucide-react-native/icons/fuel";
import Gift from "lucide-react-native/icons/gift";
import GraduationCap from "lucide-react-native/icons/graduation-cap";
import HandCoins from "lucide-react-native/icons/hand-coins";
import Handshake from "lucide-react-native/icons/handshake";
import House from "lucide-react-native/icons/house";
import Landmark from "lucide-react-native/icons/landmark";
import Package from "lucide-react-native/icons/package";
import PawPrint from "lucide-react-native/icons/paw-print";
import Pin from "lucide-react-native/icons/pin";
import Plane from "lucide-react-native/icons/plane";
import Plus from "lucide-react-native/icons/plus";
import Puzzle from "lucide-react-native/icons/puzzle";
import Receipt from "lucide-react-native/icons/receipt";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Scale from "lucide-react-native/icons/scale";
import Shapes from "lucide-react-native/icons/shapes";
import Shield from "lucide-react-native/icons/shield";
import ShieldCheck from "lucide-react-native/icons/shield-check";
import Shirt from "lucide-react-native/icons/shirt";
import ShoppingBag from "lucide-react-native/icons/shopping-bag";
import ShoppingCart from "lucide-react-native/icons/shopping-cart";
import Smartphone from "lucide-react-native/icons/smartphone";
import Sparkles from "lucide-react-native/icons/sparkles";
import Stethoscope from "lucide-react-native/icons/stethoscope";
import Tag from "lucide-react-native/icons/tag";
import Target from "lucide-react-native/icons/target";
import TrendingUp from "lucide-react-native/icons/trending-up";
import Umbrella from "lucide-react-native/icons/umbrella";
import UtensilsCrossed from "lucide-react-native/icons/utensils-crossed";
import Wallet from "lucide-react-native/icons/wallet";
import WalletCards from "lucide-react-native/icons/wallet-cards";
import Wifi from "lucide-react-native/icons/wifi";
import Wrench from "lucide-react-native/icons/wrench";
import Zap from "lucide-react-native/icons/zap";
import { categoryIcon } from "../domain/category-icons";
import type { InvestmentAssetType } from "../domain/investments";
import { isVariableSubscriptionOccurrence } from "../domain/subscriptions";
import type { PaymentSourceType } from "../domain/types";
import type { UpcomingTimelineItem } from "../domain/upcoming";
import { tr } from "../i18n/tr";
import { iconSize, useTheme } from "./theme";

/**
 * Every glyph `suggestCategoryIcon` can produce, and what it is drawn as.
 *
 * Keyed on the stored string rather than on a new enum, so nothing in the
 * database or in a backup has to change for this to take effect.
 */
const CATEGORY_GLYPHS: Record<string, LucideIcon> = {
  // Keyword rules, in the order `domain/category-icons` declares them.
  "🏠": House,
  "🛒": ShoppingCart,
  "⛽": Fuel,
  "🚌": Bus,
  "🧾": Receipt,
  "📈": TrendingUp,
  // A wallet, not a piggy bank: salary is not savings.
  "💰": Wallet,
  "🩺": Stethoscope,
  "🎓": GraduationCap,
  "👕": Shirt,
  "🎬": Clapperboard,
  "🏦": Landmark,
  "💳": CreditCard,
  "🏋️": Dumbbell,
  "✈️": Plane,
  "🎁": Gift,
  "🛡️": Shield,
  // Scales, not the colonnade: 🏦 already has that.
  "🏛️": Scale,
  "🔧": Wrench,
  "⚡": Zap,
  "💧": Droplets,
  "🔥": Flame,
  "📶": Wifi,
  "🍼": Baby,
  "🐾": PawPrint,
  "🍽️": UtensilsCrossed,
  "➕": Plus,
  // Deterministic fallbacks, expense then income.
  "🛍️": ShoppingBag,
  "📦": Package,
  "💸": HandCoins,
  "🗂️": FolderOpen,
  "🎯": Target,
  "🧩": Puzzle,
  "📌": Pin,
  "🏷️": Tag,
  "🪙": Coins,
  "💵": Banknote,
  "🤝": Handshake,
  "✨": Sparkles,
};

/**
 * A mark for a value this build has never seen — a category restored from a
 * backup written by an older version, for instance. It is deliberately a shape
 * and not a question mark: the category is fine, only its picture is unknown.
 */
const UNKNOWN_GLYPH = Shapes;

export function categoryIconComponent(category: {
  name: string;
  kind: "expense" | "income";
  /** A stored category has `null`; a template one simply omits it. */
  icon?: string | null;
}): LucideIcon {
  return CATEGORY_GLYPHS[categoryIcon({ ...category, icon: category.icon ?? null })] ?? UNKNOWN_GLYPH;
}

/**
 * Payment sources map from the TYPE, not from the stored glyph.
 *
 * The type is a closed set the schema enforces, so this mapping cannot fall
 * through — and it lets two sources that happen to share a glyph still read
 * differently, which the emoji table could not do.
 */
const SOURCE_GLYPHS: Record<PaymentSourceType, LucideIcon> = {
  credit_card: CreditCard,
  debit_card: WalletCards,
  virtual_card: ShieldCheck,
  e_wallet: Smartphone,
  cash: Banknote,
  direct_debit: RefreshCw,
  bank_transfer: Landmark,
};

export function paymentSourceIconComponent(type: PaymentSourceType): LucideIcon {
  return SOURCE_GLYPHS[type] ?? UNKNOWN_GLYPH;
}

/** One glyph per investment asset type, shared by the wallet and the product form. */
export const ASSET_TYPE_ICONS: Record<InvestmentAssetType, LucideIcon> = {
  metal: Coins,
  currency: WalletCards,
  equity: ChartNoAxesCombined,
  fund: Landmark,
  crypto: Bitcoin,
  pension: Umbrella,
};

const PAYMENT_KINDS = {
  bill: { icon: Receipt, label: tr.subs.kindBill },
  subscription: { icon: RefreshCw, label: tr.subs.kindSubscription },
  recurring_income: { icon: ArrowDownLeft, label: tr.dashboard.expectedIncome },
  scheduled_transaction: { icon: CalendarClock, label: tr.dashboard.scheduledTx },
  card_statement: { icon: CreditCard, label: tr.dashboard.cardStatement },
};

/**
 * What a coming payment is, drawn and in a word, for every list that names one. A rule stores no such word, only
 * whether its amount is each month's own, which its form offers "for bills such as electricity".
 */
export function paymentKind(
  item: Pick<UpcomingTimelineItem, "sourceType" | "refId" | "direction">,
  subscriptionById: Parameters<typeof isVariableSubscriptionOccurrence>[1],
): { icon: LucideIcon; label: string } {
  const kind = PAYMENT_KINDS[isVariableSubscriptionOccurrence({ kind: item.sourceType, refId: item.refId }, subscriptionById) ? "bill" : item.sourceType];
  // Money coming in says so by its arrow whatever it is: the amount beside it may carry no sign.
  return item.direction === "in" ? { ...kind, icon: ArrowDownLeft } : kind;
}

/**
 * The category mark, drawn.
 *
 * Decoration in every case this is used: the row, cell or option beside it
 * already carries the category's name, and an assistive technology that also
 * announced the picture would be reading the same thing twice.
 */
export function CategoryIcon({
  category,
  size = iconSize.control,
  color,
}: {
  category: { name: string; kind: "expense" | "income"; icon?: string | null };
  size?: number;
  color?: string;
}) {
  const { palette } = useTheme();
  const Icon = categoryIconComponent(category);
  return <Icon accessible={false} size={size} color={color ?? palette.accentText} strokeWidth={2} />;
}
