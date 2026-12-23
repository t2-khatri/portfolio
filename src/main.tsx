import { StrictMode, Suspense, lazy, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import "@fontsource/libre-caslon-text/latin-400.css";
import "@fontsource/libre-caslon-text/latin-400-italic.css";
import "@fontsource/libre-caslon-text/latin-700.css";
import "@fontsource/karla/latin-400.css";
import "@fontsource/karla/latin-500.css";
import "@fontsource/karla/latin-700.css";
import "@fontsource/karla/latin-800.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import App from "./App";
import "./index.css";

// The 3D code is big, so it only loads for people who open the valley.
const WorldView = lazy(() => import("./world/WorldView"));

// tekkhatri.ninja always opens the valley, also after a refresh. Only a link to a section, such as #about, opens the page.
const wantsPage = () => !["", "#", "#valley", "#top"].includes(location.hash);

function Root() {
  const [page, setPage] = useState(wantsPage);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const change = () => { if (wantsPage()) setPage(true); };
    // The two buttons that switch between the valley and the page
    const click = (e: MouseEvent) => {
      const to = (e.target as Element).closest?.("a")?.getAttribute("href");
      if (to === "#valley") { setFailed(false); setPage(false); }
      if (to === "#top") setPage(true);
    };
    window.addEventListener("hashchange", change);
    document.addEventListener("click", click);
    return () => { window.removeEventListener("hashchange", change); document.removeEventListener("click", click); };
  }, []);
  useEffect(() => {
    if (!page) return;
    if (wantsPage()) document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: "instant" });
    else window.scrollTo({ top: 0, behavior: "instant" });
  }, [page]);
  // No 3D on this device: show the page.
  const fail = useCallback(() => { setFailed(true); setPage(true); }, []);
  if (page) return (
    <>
      <App />
      <a href="#valley" className="to-valley">{failed ? "The 3D world could not start here. Try again" : "Drive the 3D world"}</a>
    </>
  );
  return (
    <Suspense fallback={<p className="fixed inset-0 grid place-items-center" style={{ background: "#22163c", color: "#fff1df" }}>Building the valley</p>}>
      <WorldView onFail={fail} />
    </Suspense>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* "user" makes every animation respect prefers-reduced-motion */}
    <MotionConfig reducedMotion="user">
      <Root />
    </MotionConfig>
  </StrictMode>
);
