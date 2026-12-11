import Service from '@ember/service';

/**
 * Milliseconds a download's URL is kept:  long after the browser has started
 * reading it, as some read it only once the download is under way.
 */
const URL_LIFETIME = 60_000;

/**
 * Saves files the app makes to the user's downloads.  A service, so tests can
 * stand in for it and see what's saved without downloading anything.
 */
export default class DownloadsService extends Service {
  /**
   * @param blob - the file's contents, and type
   * @param filename - what it's saved as
   */
  start(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), URL_LIFETIME);
  }
}
