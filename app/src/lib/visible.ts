/**
 * Minuteries économes : rien ne tourne quand l'application est cachée (fenêtre réduite,
 * application Android en arrière-plan, autre source sur le téléviseur). Au retour, la
 * fonction est appelée une fois pour rattraper l'état.
 */
export function visibleInterval(fn: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  const start = () => {
    if (timer === undefined) timer = setInterval(fn, ms);
  };
  const stop = () => {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
  };
  const onVisibility = () => {
    if (document.hidden) stop();
    else {
      fn();
      start();
    }
  };
  if (!document.hidden) start();
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    stop();
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
