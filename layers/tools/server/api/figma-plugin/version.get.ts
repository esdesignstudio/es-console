import {
  PLUGIN_DOWNLOAD_URL,
  PLUGIN_LATEST_VERSION,
  PLUGIN_MIN_SUPPORTED_VERSION,
} from '../../utils/figmaCapture/pluginVersion'

/** GET /api/figma-plugin/version — 外掛啟動時檢查版本（不需 token）。 */
export default defineEventHandler(() => ({
  latest: PLUGIN_LATEST_VERSION,
  minSupported: PLUGIN_MIN_SUPPORTED_VERSION,
  downloadUrl: PLUGIN_DOWNLOAD_URL,
}))
