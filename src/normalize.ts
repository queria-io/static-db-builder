/** One spelling for letter case and character width. The build and the client must share it. */
export const normalize = (text: string) => text.normalize("NFKC").toLowerCase();
