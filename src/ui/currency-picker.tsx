/**
 * The one currency control: a chip that opens the full list in one tap. A
 * row of TRY/USD/EUR chips with an "other" chip beside it was a second way to
 * choose the same thing, and the owner asked for one.
 *
 * Changing the selection never converts what the user typed. The amount is
 * theirs; only its currency changes.
 */

import { type ComponentProps, useRef, useState } from "react";
import { Text, useWindowDimensions, View, type ViewInstance } from "react-native";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import type { LucideIcon } from "lucide-react-native";
import { chipPill } from "./components";
import { Leave } from "../kit/ui/dialog";
import { shouldUseWideGutter } from "../kit/ui/responsive";
import { SelectOptions } from "./selection-controls";
import { SUPPORTED_CURRENCIES, type Currency } from "../services/fx-fetch";
import { CURRENCY_INFO, currencyLabel } from "../domain/fx-provider";
import { tr } from "../i18n/tr";
import { FOCUS_BOX } from "../kit/ui/focus-ring";
import { Press } from "../kit/ui/press";
import { chip, iconSize, iconStroke, type, useTheme } from "./theme";

/** In a row, a phone's pill fills its line, two of them alike until a larger text size needs their own widths; a wide form keeps it small. */
function usePillRoom() {
  const { width, fontScale } = useWindowDimensions();
  return shouldUseWideGutter(width) ? ({ alignSelf: "flex-start" } as const) : ({ flexGrow: 1, flexBasis: fontScale > 1.3 ? "auto" : "40%" } as const);
}

/** A pill that states one choice of a form, filled while it differs from the default. Its role and state are the caller's. */
export function OptionPill({ on, text, icon: Icon, end: End, ...press }: Omit<ComponentProps<typeof Press>, "children" | "style"> & {
  on: boolean;
  text: string;
  icon?: LucideIcon;
  end?: LucideIcon;
}) {
  const { palette } = useTheme();
  const color = on ? palette.onPrimary : palette.textSecondary;
  const room = usePillRoom();
  return (
    <Press {...press} style={{ minHeight: chip.height, justifyContent: "center", ...room }}>
      {(state) => (
        <View {...FOCUS_BOX} style={chipPill(palette, state, on)}>
          {Icon ? <Icon accessible={false} size={iconSize.compact} color={color} strokeWidth={iconStroke.regular} /> : null}
          <Text style={[type.button, { color }]}>{text}</Text>
          {End ? <End accessible={false} size={iconSize.compact} color={color} strokeWidth={iconStroke.regular} /> : null}
        </View>
      )}
    </Press>
  );
}

/**
 * The currency as a chip that is the dropdown itself: one tap lists every currency.
 *
 * `value` is deliberately a plain string: the column is free text, so a row
 * written before this list existed can hold a code the app no longer offers.
 * Such a value is shown as-is and left alone — quietly rewriting it would
 * change what a stored amount means.
 */
export function CurrencySelect({ value, onChange, resting = "TRY", testID }: {
  value: string;
  onChange: (currency: Currency) => void;
  /** The default a form's chip lights away from; null where no currency is one, as in the converter. */
  resting?: Currency | null;
  testID?: string;
}) {
  const [open, setOpen] = useState(false);
  const pill = useRef<ViewInstance>(null);
  const room = usePillRoom();
  return (
    <>
      <View ref={pill} style={room}>
        <OptionPill
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={tr.tx.changeCurrency(currencyLabel(value))}
          on={resting != null && value !== resting}
          text={currencyLabel(value)}
          end={ChevronDown}
          onPress={() => setOpen(true)}
        />
      </View>
      <Leave>
        {open ? (
          <SelectOptions<Currency>
            label={tr.tx.currency}
            options={SUPPORTED_CURRENCIES.map((code) => ({ value: code, label: `${CURRENCY_INFO[code].name} · ${code}`, icon: CURRENCY_INFO[code].flag }))}
            value={value as Currency}
            onChange={onChange}
            onClose={() => setOpen(false)}
            returnFocusRef={pill}
          />
        ) : null}
      </Leave>
    </>
  );
}
