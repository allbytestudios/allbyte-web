/** Where each product lives. Every link to them goes through here, so moving one to its own address is one change. */
/** The game and the engine have their own addresses. Both show a page of this site (/nesis/ and /lasse-engine/), and
 *  both pages use full links, because on their own address "/" is the page itself. In development they stay local. */
const here = import.meta.env.DEV;
export const SITE = here ? "" : "https://allbyte.studio";
export const STUDIO = `${SITE}/`;
export const NESIS = here ? "/nesis/" : "https://chroniclesofnesis.com/";
export const LASSE = here ? "/lasse-engine/" : "https://lasseengine.com/";
export const ACADEMY = "https://jacquardacademy.com/";
export const LASSE_SOURCE = "https://github.com/allbytestudios/lasse-engine";
/** Small games and the engine's tools, to try without installing anything. */
export const LASSE_TRY = "https://play.lasseengine.com/";

/** True on a product's own address. Login, saves and the game itself belong to allbyte.studio. */
export const onOwnAddress = () => /(^|\.)(chroniclesofnesis|lasseengine)\.com$/.test(location.hostname);
