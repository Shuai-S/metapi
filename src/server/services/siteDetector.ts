import { detectPlatform } from './platforms/index.js';
import { detectSiteInitializationPreset } from '../../shared/siteInitializationPresets.js';
import { analyzePrimarySiteUrl } from '../../shared/sitePrimaryUrl.js';
import type { PlatformDetectionContext } from './platforms/base.js';

export async function detectSite(url: string, context?: PlatformDetectionContext) {
  const analyzed = analyzePrimarySiteUrl(url);
  const detectionUrl = analyzed.canonicalUrl;
  const persistedUrl = analyzed.persistedUrl || detectionUrl;
  const preset = detectSiteInitializationPreset(detectionUrl);
  if (preset) {
    return {
      url: persistedUrl,
      platform: preset.platform,
      initializationPresetId: preset.id,
    };
  }
  const detected = await detectPlatform(detectionUrl, context);
  if (!detected) return null;
  const { adapter, primaryUrl } = detected;
  return {
    url: primaryUrl ?? persistedUrl,
    platform: adapter.platformName,
    ...(adapter.supportsCheckinPresets ? { supportsCheckinPresets: true } : {}),
  };
}
