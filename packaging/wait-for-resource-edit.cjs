const { open } = require("node:fs/promises");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

// Windows may briefly hold the new executable after the ASAR integrity update.
// Confirm write access without truncating it before the builder edits its icon.
module.exports = async ({ appOutDir, electronPlatformName, packager }) => {
  if (electronPlatformName !== "win32") return;
  const file = join(appOutDir, packager.appInfo.productFilename + ".exe");
  const deadline = Date.now() + 15000;
  // A single successful probe can fall between two Windows file locks.
  let ready = 0;
  while (ready < 6) {
    await delay(500);
    try {
      const handle = await open(file, "r+");
      await handle.close();
      ready++;
    } catch (error) {
      if (
        !["EBUSY", "EACCES", "EPERM"].includes(error.code) ||
        Date.now() > deadline
      )
        throw error;
      ready = 0;
    }
  }
};
