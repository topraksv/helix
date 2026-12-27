/** Helix's tour drawings, one per slide (`tr.tour.slides`), and whether this account already holds data. */

import type { ReactNode } from "react";
import { View } from "react-native";
import Banknote from "lucide-react-native/icons/banknote";
import Check from "lucide-react-native/icons/check";
import CloudUpload from "lucide-react-native/icons/cloud-upload";
import Plus from "lucide-react-native/icons/plus";
import type { LucideIcon } from "lucide-react-native";

import { useSession } from "../kit/auth/session";
import { kv } from "../kit/services/kv";
import { isSupabaseConfigured } from "../kit/sync/supabase";
import { Frame, Line } from "../kit/ui/tour-frame";
import { circle, iconSize, iconStroke, radius, spacing, tour, type Palette } from "../ui/theme";

/** Where this device remembered the tour as seen before the kit's key (`src/kit/ui/tour.tsx`). */
const SEEN_BEFORE_KEY = "helix.tour.done";

/**
 * Whose first run it is comes from the account, not the device: a second browser of an account with years of records
 * looks new to the device alone. Only the session that signed up is new; without a cloud there is no sign-up to ask,
 * and that workspace cannot exist on a second device.
 */
export async function holdsData(): Promise<boolean> {
  if (isSupabaseConfigured && !useSession.getState().isNewSignup) return true;
  return (await kv.get(SEEN_BEFORE_KEY)) === "true";
}

function Panel({ palette, children }: { palette: Palette; children: ReactNode }) {
  return <View style={{ flex: 1, gap: spacing.xs, padding: spacing.sm, borderRadius: radius.md, backgroundColor: palette.surface }}>{children}</View>;
}

/** The round accent mark that says what the screen does. */
function Badge({ palette, icon: Icon }: { palette: Palette; icon: LucideIcon }) {
  return (
    <View style={{ width: tour.mark, height: tour.mark, borderRadius: circle(tour.mark), alignItems: "center", justifyContent: "center", backgroundColor: palette.primary }}>
      <Icon accessible={false} size={iconSize.compact} color={palette.onPrimary} strokeWidth={iconStroke.mark} />
    </View>
  );
}

/** Bars standing on one line, each a share of the drawing's height. */
function Bars({ heights, tones }: { heights: readonly number[]; tones: readonly string[] }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: spacing.xs, height: tour.art / 2 }}>
      {heights.map((height, at) => (
        <View key={height} style={{ width: tour.block, height: (tour.art / 2) * height, borderRadius: radius.sm, backgroundColor: tones[at] }} />
      ))}
    </View>
  );
}

const row = { flexDirection: "row", alignItems: "center", gap: spacing.sm } as const;

export function Artwork({ step, palette }: { step: number; palette: Palette }) {
  const text = palette.textSecondary;
  if (step === 0) {
    // Durum: the balance, and the month it is heading into.
    return (
      <Frame palette={palette}>
        <View style={row}>
          <Panel palette={palette}>
            <Line width="40%" color={text} />
            <View style={{ width: "75%", height: tour.block, borderRadius: radius.sm, backgroundColor: palette.textStrong }} />
            <Line width="55%" color={palette.positive} />
          </Panel>
          <Bars heights={[0.4, 0.7, 0.5, 0.95]} tones={[palette.surfaceStrong, palette.surfaceStrong, palette.surfaceStrong, palette.primary]} />
        </View>
      </Frame>
    );
  }
  if (step === 1) {
    // The entries of a day, and the one being added.
    return (
      <Frame palette={palette}>
        <View style={row}>
          <View style={{ flex: 1, gap: spacing.xs }}>
            {([["60%", palette.negative], ["45%", palette.negative], ["70%", palette.positive]] as const).map(([width, tone]) => (
              <View key={width} style={{ ...row, justifyContent: "space-between", padding: spacing.sm, borderRadius: radius.sm, backgroundColor: palette.surface }}>
                <View style={{ flex: 1 }}><Line width={width} color={text} /></View>
                <Line width="18%" color={tone} />
              </View>
            ))}
          </View>
          <Badge palette={palette} icon={Plus} />
        </View>
      </Frame>
    );
  }
  if (step === 2) {
    // Mali Tablo: months down, items across, one cell open.
    return (
      <Frame palette={palette}>
        <View style={{ gap: spacing.xs }}>
          {[0, 1, 2, 3].map((line) => (
            <View key={line} style={{ flexDirection: "row", gap: spacing.xs }}>
              {[0, 1, 2, 3, 4].map((column) => (
                <View
                  key={column}
                  style={{
                    flex: 1,
                    height: tour.block - spacing.xs,
                    borderRadius: spacing.xs,
                    backgroundColor: line === 2 && column === 3 ? palette.primary : line === 0 || column === 0 ? palette.surfaceStrong : palette.surface,
                  }}
                />
              ))}
            </View>
          ))}
        </View>
      </Frame>
    );
  }
  if (step === 3) {
    // Payments that come round: one already ticked, two on their way.
    return (
      <Frame palette={palette}>
        <View style={{ flexDirection: "row", gap: spacing.sm }}>
          {[true, false, false].map((paid, at) => (
            <Panel key={at} palette={palette}>
              {paid ? <Badge palette={palette} icon={Check} /> : <View style={{ width: tour.mark, height: tour.mark, borderRadius: circle(tour.mark), backgroundColor: palette.surfaceStrong }} />}
              <Line width="80%" color={palette.textStrong} />
              <Line width="50%" color={text} />
            </Panel>
          ))}
        </View>
      </Frame>
    );
  }
  if (step === 4) {
    // A pay day, and the balance it is added to.
    return (
      <Frame palette={palette}>
        <View style={row}>
          <Panel palette={palette}>
            <Line width="50%" color={text} />
            <Line width="80%" color={palette.positive} />
          </Panel>
          <Badge palette={palette} icon={Banknote} />
          <Panel palette={palette}>
            <Line width="50%" color={text} />
            <Line width="80%" color={palette.textStrong} />
          </Panel>
        </View>
      </Frame>
    );
  }
  if (step === 5) {
    // Yatırımlar: what each product is worth, and the whole beside them.
    return (
      <Frame palette={palette}>
        <View style={row}>
          <Bars heights={[0.45, 0.8, 0.6, 1]} tones={[palette.secondary, palette.primary, palette.tertiary, palette.primary]} />
          <Panel palette={palette}>
            <Line width="45%" color={text} />
            <View style={{ width: "80%", height: tour.block, borderRadius: radius.sm, backgroundColor: palette.textStrong }} />
            <Line width="35%" color={palette.positive} />
          </Panel>
        </View>
      </Frame>
    );
  }
  // Two devices, one account.
  const device = (
    <Panel palette={palette}>
      <View style={{ width: tour.mark, height: tour.mark, borderRadius: radius.sm, backgroundColor: palette.primarySoft }} />
      <Line width="80%" color={palette.textStrong} />
      <Line width="50%" color={text} />
    </Panel>
  );
  return (
    <Frame palette={palette}>
      <View style={row}>
        {device}
        <Badge palette={palette} icon={CloudUpload} />
        {device}
      </View>
    </Frame>
  );
}
