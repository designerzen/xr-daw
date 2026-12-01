import "./component";

// The standalone website uses exactly the same component as embedded hosts.
const studio = document.querySelector("xr-daw")!;
studio.addEventListener("ready", () => {
  (window as Window & { __xrDawStarted?: boolean }).__xrDawStarted = true;
  try {
    sessionStorage.removeItem("xr-daw.boot-reload");
  } catch {}
});
