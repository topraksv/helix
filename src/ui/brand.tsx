/** Helix's mark, the helix with its rungs and ten leaves. The drawing and its timeline are `brand-art.ts`; what plays them is the kit's. */

import { brandOf } from "../kit/ui/brand-mark";

export const { BrandMark, LAUNCH_HEIGHT, preloadBrandMark } = brandOf({ launch: 130, aspect: { large: 0.8013, small: 0.9404 }, load: () => import("./brand-art") });
