/*
 * The add-item form on the offline page. Saves to the same on-device queue as
 * the app (see offline-store.js), which uploads it once it is online again.
 */
(function () {
  const offline = window.ShareStuffOffline;
  const form = document.getElementById("add-form");
  const fields = document.getElementById("add-fields");
  const notice = document.getElementById("add-notice");
  const message = document.getElementById("add-message");
  const waiting = document.getElementById("waiting");
  const waitingTitle = document.getElementById("waiting-title");
  const waitingList = document.getElementById("waiting-list");
  const othersNote = document.getElementById("others-note");
  const photoInput = document.getElementById("photo");

  // The server's limits: item-photo.server.ts, tag.ts.
  const MAX_PHOTO_BYTES = 512 * 1024;
  const MAX_TAGS = 10;
  const MAX_TAG_LENGTH = 30;

  let userId = null;

  // The page reloads itself once back online, which must not eat a half-typed
  // item. The inline script in offline.html asks before doing so.
  window.hasUnsavedItem = () =>
    Array.from(form.elements).some(
      (field) => field.name && field.type !== "submit" && field.value !== ""
    );

  function say(text, isError) {
    message.textContent = text;
    message.className = isError ? "error" : "success";
    message.hidden = false;
  }

  function plural(count) {
    return count === 1 ? "1 item" : count + " items";
  }

  async function render() {
    const { own, othersCount } = await offline.read(userId);

    waiting.hidden = own.length === 0;
    waitingTitle.textContent = "Waiting to upload (" + own.length + ")";
    waitingList.textContent = "";
    own.forEach((item) => {
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = item.name + (item.photo ? " (with photo)" : "");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "plain";
      button.textContent = "Discard";
      button.setAttribute("aria-label", "Discard " + item.name);
      button.addEventListener("click", async () => {
        if (!confirm("Discard " + item.name + "? It hasn't been uploaded.")) {
          return;
        }
        await offline.remove(item.clientRequestId);
        await render();
      });
      row.append(label, button);
      waitingList.append(row);
    });

    // Never the contents: this may be a shared device.
    othersNote.hidden = othersCount === 0;
    othersNote.textContent = userId
      ? plural(othersCount) + " saved by another account on this device."
      : plural(othersCount) +
        " saved on this device. Whoever added them needs to sign in to upload them.";
  }

  function parseTags(value) {
    const seen = new Set();
    return value
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => {
        const key = tag
          .toLowerCase()
          .replace(/[^a-z0-9\s-]/g, "")
          .trim();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("Unreadable image"));
      };
      image.src = url;
    });
  }

  /** Scales down and re-encodes until the photo is small enough to upload. */
  async function preparePhoto(file) {
    const image = await loadImage(file);
    const steps = [
      [1600, 0.82],
      [1600, 0.65],
      [1200, 0.65],
      [900, 0.5],
    ];
    for (const [maxSide, quality] of steps) {
      const longest = Math.max(image.naturalWidth, image.naturalHeight);
      const scale = Math.min(1, maxSide / longest);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      // JPEG has no transparency; without this it turns black.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", quality)
      );
      if (blob && blob.size <= MAX_PHOTO_BYTES) {
        const bytes = await blob.arrayBuffer();
        return { bytes, type: "image/jpeg", name: "photo.jpg" };
      }
    }
    throw new Error("Photo too large");
  }

  async function registerSync() {
    try {
      const registration = await navigator.serviceWorker.ready;
      await registration.sync.register(offline.SYNC_TAG);
    } catch {
      // Not supported everywhere; the app uploads when it is next opened.
    }
  }

  async function save() {
    const value = (name) => form.elements[name].value.trim();
    const baseName = value("name");
    // As composeItemName in app/utils/item-form.ts: books carry their edition
    // in the title.
    const edition = value("category") === "Book" ? value("edition") : "";
    const name = edition ? baseName + " (" + edition + ")" : baseName;
    if (!baseName) {
      say("Item name is required.", true);
      form.elements.name.focus();
      return;
    }
    const tags = parseTags(value("tags"));
    if (tags.length > MAX_TAGS) {
      say("You can add at most " + MAX_TAGS + " tags.", true);
      return;
    }
    if (tags.some((tag) => tag.length > MAX_TAG_LENGTH)) {
      say("Each tag must be " + MAX_TAG_LENGTH + " characters or fewer.", true);
      return;
    }

    let photo = null;
    if (photoInput.files[0]) {
      try {
        photo = await preparePhoto(photoInput.files[0]);
      } catch {
        photoInput.value = "";
        say(
          "That photo couldn't be used. Pick another, or save without one.",
          true
        );
        return;
      }
    }

    const { photoDropped } = await offline.add(userId, {
      name,
      description: value("description"),
      category: value("category"),
      condition: value("condition"),
      tags,
      photo,
      photoUrl: null,
    });

    form.reset();
    say(
      name +
        " is saved on this device and will upload when you're back online." +
        (photoDropped ? " There wasn't room for its photo." : ""),
      false
    );
    form.elements.name.focus();
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    registerSync();
    await render();
  }

  // The edition only applies to books.
  const editionField = document.getElementById("edition-field");
  const syncEditionField = () => {
    editionField.hidden = form.elements.category.value !== "Book";
  };
  form.elements.category.addEventListener("change", syncEditionField);
  form.addEventListener("reset", () => window.setTimeout(syncEditionField, 0));

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    fields.disabled = true;
    try {
      await save();
    } catch {
      say(
        "This couldn't be saved on your device. What you entered is still here.",
        true
      );
    } finally {
      fields.disabled = false;
    }
  });

  (async () => {
    try {
      userId = await offline.getSignedInUser();
      await render();
    } catch {
      notice.textContent =
        "This browser doesn't let ShareStuff save items on the device, so adding items needs a connection.";
      return;
    }
    if (!userId) {
      notice.textContent = "Sign in when you're online to add items offline.";
      return;
    }
    notice.textContent =
      "Saved on this device, then uploaded when you're back online.";
    fields.disabled = false;
    // Opened from the "Add item" shortcut or link.
    if (location.pathname === "/items/new") form.elements.name.focus();
  })();
})();
