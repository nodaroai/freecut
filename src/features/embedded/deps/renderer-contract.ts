/** The render engine, for frames rendered off-screen for a parent page. */
export { collectVisibleTextFontFamilies } from '@/runtime/composition-runtime/utils/scene-assembly'
export { downscaleCanvas } from '@/runtime/renderer/progressive-downscale'

/** The renderer itself, loaded on first use: most sessions never render a frame. */
export const importCompositionRenderer = () => import('@/runtime/renderer/client-render-engine')
