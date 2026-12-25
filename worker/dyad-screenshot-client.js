(() => {
  // Keep the raw RGBA canvas at or below ~16 MiB. html-to-image may allocate
  // more than one intermediate surface, so relying on its 16,384px
  // per-dimension fallback is not enough to avoid renderer OOMs.
  const MAX_SCREENSHOT_DIMENSION = 4096;
  const MAX_SCREENSHOT_PIXELS = 4 * 1024 * 1024;
  let activeCapturePromise = null;

  function getLargestDimension(...values) {
    const validValues = values.filter(
      (value) => Number.isFinite(value) && value > 0,
    );
    return validValues.length > 0 ? Math.ceil(Math.max(...validValues)) : 1;
  }

  function getFullPageDimensions() {
    const root = document.documentElement;
    const body = document.body;

    return {
      width: getLargestDimension(
        root?.scrollWidth,
        root?.offsetWidth,
        root?.clientWidth,
        body?.scrollWidth,
        body?.offsetWidth,
        body?.clientWidth,
        window.innerWidth,
      ),
      height: getLargestDimension(
        root?.scrollHeight,
        root?.offsetHeight,
        root?.clientHeight,
        body?.scrollHeight,
        body?.offsetHeight,
        body?.clientHeight,
        window.innerHeight,
      ),
    };
  }

  function getViewportDimensions() {
    const root = document.documentElement;
    return {
      width: getLargestDimension(root?.clientWidth, window.innerWidth),
      height: getLargestDimension(root?.clientHeight, window.innerHeight),
    };
  }

  function fitsScreenshotBudget({ width, height }) {
    return (
      width <= MAX_SCREENSHOT_DIMENSION &&
      height <= MAX_SCREENSHOT_DIMENSION &&
      width * height <= MAX_SCREENSHOT_PIXELS
    );
  }

  function fitScreenshotToBudget({ width, height }) {
    const scale = Math.min(
      1,
      MAX_SCREENSHOT_DIMENSION / width,
      MAX_SCREENSHOT_DIMENSION / height,
      Math.sqrt(MAX_SCREENSHOT_PIXELS / (width * height)),
    );

    return {
      width: Math.max(1, Math.floor(width * scale)),
      height: Math.max(1, Math.floor(height * scale)),
    };
  }

  function getScreenshotDimensions() {
    const fullPage = getFullPageDimensions();
    if (fitsScreenshotBudget(fullPage)) {
      return { ...fullPage, fullPage, isViewport: false };
    }

    const viewport = getViewportDimensions();
    const boundedViewport = fitScreenshotToBudget(viewport);
    console.warn(
      `[dyad-screenshot] Full page ${fullPage.width}x${fullPage.height} exceeds the screenshot memory budget; capturing viewport ${boundedViewport.width}x${boundedViewport.height} instead.`,
    );
    return {
      ...boundedViewport,
      fullPage,
      isViewport: true,
      viewport,
    };
  }

  function getScrollOffset(primaryValue, fallbackValue) {
    const value = Number.isFinite(primaryValue) ? primaryValue : fallbackValue;
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  }

  async function captureScreenshotOnce() {
    try {
      // Use html-to-image if available
      if (typeof htmlToImage !== "undefined") {
        const dimensions = getScreenshotDimensions();
        const options = {
          width: dimensions.width,
          height: dimensions.height,
          // html-to-image otherwise multiplies the canvas by devicePixelRatio,
          // which can turn a bounded screenshot into a 4-9x memory spike.
          pixelRatio: 1,
        };

        if (dimensions.isViewport) {
          const scrollX = getScrollOffset(window.scrollX, window.pageXOffset);
          const scrollY = getScrollOffset(window.scrollY, window.pageYOffset);
          const scale = Math.min(
            dimensions.width / dimensions.viewport.width,
            dimensions.height / dimensions.viewport.height,
          );

          // html-to-image always clones from the document origin. Offset the
          // clone to the current scroll position so the bounded fallback
          // captures what the user is actually viewing. Avoid a transform:
          // transforms establish a containing block for fixed descendants and
          // would shift fixed headers, floating buttons, and modals along with
          // the scrolled document content. CSS zoom keeps unusually large
          // viewports within the same pixel budget without changing that
          // fixed-position containing block.
          options.style = {
            position: "relative",
            left: `${-scrollX}px`,
            top: `${-scrollY}px`,
            zoom: `${scale}`,
            width: `${dimensions.fullPage.width}px`,
            height: `${dimensions.fullPage.height}px`,
          };
        }

        return await htmlToImage.toPng(document.body, options);
      }
      throw new Error("html-to-image library not found");
    } catch (error) {
      console.error("[dyad-screenshot] Failed to capture screenshot:", error);
      throw error;
    }
  }

  async function captureScreenshot() {
    // HMR, a commit, and the annotator can request a screenshot at nearly the
    // same time. Reuse one bounded capture instead of allocating a canvas for
    // every request.
    if (activeCapturePromise) {
      return activeCapturePromise;
    }

    activeCapturePromise = captureScreenshotOnce();
    try {
      return await activeCapturePromise;
    } finally {
      activeCapturePromise = null;
    }
  }
  async function handleScreenshotRequest(requestId) {
    try {
      console.debug("[dyad-screenshot] Capturing screenshot...");

      const dataUrl = await captureScreenshot();

      console.debug("[dyad-screenshot] Screenshot captured successfully");

      // Send success response to parent
      window.parent.postMessage(
        {
          type: "dyad-screenshot-response",
          requestId,
          success: true,
          dataUrl: dataUrl,
        },
        "*",
      );
    } catch (error) {
      console.error("[dyad-screenshot] Screenshot capture failed:", error);

      // Send error response to parent
      window.parent.postMessage(
        {
          type: "dyad-screenshot-response",
          requestId,
          success: false,
          error: error.message,
        },
        "*",
      );
    }
  }

  // On-demand review of the current document only. Return counts, never
  // text, URLs, form values, snippets, IDs or screenshots.
  // Restrict the hint to direct text with two opaque, solid computed colors.
  // Composited backgrounds and hidden content need manual inspection.
  function luminance(value) {
    const match = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
    if (!match || match.slice(1).some((c) => Number(c) > 255)) return null;
    const [r, g, b] = match.slice(1).map((c) => {
      const s = Number(c) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrastHint(node, counts) {
    if (
      node.matches("style,script,title,noscript,template") ||
      !Array.prototype.some.call(
        node.childNodes,
        (n) => n.nodeType === 3 && n.nodeValue?.trim(),
      )
    )
      return;
    if (
      counts.contrastMeasured + counts.contrastUnknown >= 300 ||
      !window.getComputedStyle
    ) {
      counts.contrastUnknown++;
      return;
    }
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return;
    const fg = luminance(style.color),
      bg = luminance(style.backgroundColor);
    if (
      fg === null ||
      bg === null ||
      style.opacity !== "1" ||
      style.backgroundImage !== "none" ||
      style.textShadow !== "none" ||
      style.filter !== "none" ||
      style.mixBlendMode !== "normal"
    ) {
      counts.contrastUnknown++;
      return;
    }
    counts.contrastMeasured++;
    if ((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) < 4.5)
      counts.contrastLow++;
  }
  function inspectPage(requestId) {
    const counts = {
      alt: 0,
      label: 0,
      button: 0,
      heading: 0,
      overflow: 0,
      main: 0,
      contrastMeasured: 0,
      contrastLow: 0,
      contrastUnknown: 0,
      duplicateId: 0,
      brokenLabel: 0,
      positiveTab: 0,
      smallTargets: 0,
      clippedTargets: 0,
      unknownTargets: 0,
      clickOnly: 0,
      link: 0,
    };
    const root = document.documentElement;
    const walker = document.createTreeWalker(root, 1);
    let scanned = 0;
    let truncatedLabels = false;
    const seenIds = new Set();
    let heading = 0;
    let node;
    while (scanned < 3000 && (node = walker.nextNode())) {
      scanned++;
      if (node.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
      contrastHint(node, counts);
      if (
        node.matches(
          'button:not(:disabled),input:not([type="hidden"]):not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],[role="button"]',
        ) &&
        !node.matches('[aria-disabled="true"],:disabled')
      ) {
        const box = node.getBoundingClientRect();
        if (
          !Number.isFinite(box.width) ||
          !Number.isFinite(box.height) ||
          box.width <= 0 ||
          box.height <= 0
        )
          counts.unknownTargets++;
        else {
          if (box.width < 24 || box.height < 24) counts.smallTargets++;
          if (
            window.innerWidth > 0 &&
            (box.left < 0 || box.right > window.innerWidth)
          )
            counts.clippedTargets++;
        }
      }
      if (node.id) {
        if (seenIds.has(node.id)) counts.duplicateId++;
        seenIds.add(node.id);
      }
      const raw = node.getAttribute("aria-labelledby")?.trim();
      // Bound lookups, even for an unusually large list of references.
      const ids = raw ? raw.slice(0, 2048).split(/\s+/, 33) : [];
      const targets = ids.slice(0, 32).map((id) => document.getElementById(id));
      if (raw?.length > 2048 || ids.length > 32) truncatedLabels = true;
      if (
        targets.some((t) => !t) ||
        (node.matches("label[for]") && !node.control)
      )
        counts.brokenLabel++;
      const name =
        node.getAttribute("aria-label")?.trim() ||
        targets.some(
          (t) =>
            t?.textContent?.trim() || t?.getAttribute("aria-label")?.trim(),
        ) ||
        node.getAttribute("title")?.trim();
      if (
        node.matches(
          'img:not([alt]):not([role="presentation"]):not([role="none"])',
        ) &&
        !name
      )
        counts.alt++;
      if (
        node.matches(
          'input:not([type="hidden"]):not([type="submit"]):not([type="reset"]):not([type="button"]):not([type="image"]),select,textarea',
        ) &&
        !name &&
        !node.labels?.length
      )
        counts.label++;
      if (
        node.matches("button") &&
        !name &&
        !node.textContent?.trim() &&
        !node.querySelector('img[alt]:not([alt=""])')
      )
        counts.button++;
      if (node.matches('main:not([role]),[role="main"]')) counts.main++;
      if (
        node.hasAttribute("tabindex") &&
        Number(node.getAttribute("tabindex")) > 0
      )
        counts.positiveTab++;
      if (
        node.matches(
          '[role="button"]:not(button,input,a[href],[aria-disabled="true"])',
        ) &&
        node.tabIndex < 0
      )
        counts.clickOnly++;
      if (
        node.matches("a[href]") &&
        !name &&
        !node.textContent?.trim() &&
        !node.querySelector('img[alt]:not([alt=""])')
      )
        counts.link++;
      if (node.matches("h1,h2,h3,h4,h5,h6")) {
        const level = Number(node.tagName.slice(1));
        if (heading && level > heading + 1) counts.heading++;
        heading = level;
      }
    }
    counts.overflow = Math.max(0, root.scrollWidth - root.clientWidth);
    window.parent.postMessage(
      {
        type: "dyad-quality-result",
        requestId,
        counts,
        scanned,
        width: window.innerWidth,
        height: window.innerHeight,
        partial: truncatedLabels || (scanned === 3000 && !!walker.nextNode()),
      },
      "*",
    );
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;

    if (
      event.data?.type === "dyad-inspect-quality" &&
      typeof event.data.requestId === "string" &&
      event.data.requestId.length <= 64
    ) {
      inspectPage(event.data.requestId);
    }
    if (event.data?.type === "dyad-take-screenshot") {
      handleScreenshotRequest(event.data.requestId);
    }
  });
})();
