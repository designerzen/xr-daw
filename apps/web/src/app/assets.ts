import { AssetType, defineAssets } from "@iwsdk/core";

import { assetUrl } from "./asset-url";

export default defineAssets({
  transport: {
    url: assetUrl("ui/transport.uikitml"),
    type: AssetType.UIKitML,
    name: "Transport",
  },
});
