export const h3ImageId = 'local/minimax-h3-image';
export const h3ImageBinding = { model: h3ImageId, providerId: 'local-minimax-h3' };

export function prefersH3Image(model?: string, provider?: string, mode?: string) {
  const id = model?.trim();
  return mode !== 'upscale' && (!provider || provider === h3ImageBinding.providerId)
    && (!id || id === 'default' || id === h3ImageId);
}

const sizes: Record<string, [number, number]> = {
  '1:1': [2048, 2048], '16:9': [2688, 1504], '9:16': [1504, 2688],
  '4:3': [2304, 1728], '3:4': [1728, 2304], '3:2': [2464, 1632],
  '2:3': [1632, 2464], '21:9': [3072, 1312],
};

export function h3ImageSize(aspect = '', resolution = '', edit = false) {
  if (edit && (!aspect || aspect === 'auto')) return { width: 0, height: 0 };
  const [w, h] = Object.hasOwn(sizes, aspect) ? sizes[aspect] : sizes['1:1'];
  const scale = Number(/^(\d+)k$/i.exec(resolution)?.[1]) >= 4 ? 4096 / Math.max(w, h) : 1;
  return { width: Math.round(w * scale / 32) * 32, height: Math.round(h * scale / 32) * 32 };
}
