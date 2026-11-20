export function mountEyeTracker(host, within) {
  let disposed = false;
  let root;
  Promise.all([import('react'), import('react-dom/client'), import('./EyeTracker.tsx')])
    .then(([{ createElement }, { createRoot }, { EyeTracker }]) => {
      if (disposed) return;
      root = createRoot(host);
      root.render(createElement(EyeTracker, {
        shape: 'Capsule', eyeWidth: 1.25, eyeHeight: 1.2, follow: 28, within,
      }));
    })
    .catch((cause) => console.error('动态眼睛加载失败', cause));
  return () => {
    disposed = true;
    root?.unmount();
  };
}
