import { randomUuid } from 'whiteboard-frontend/utils/uuid';

/**
 * This tab's ID, made up as the app boots and kept until the tab closes.
 * It goes on every path write (see `ApiService`) and on the live changes
 * socket (see `ChangesService`), so the API never tells this tab about its
 * own changes.  Made up here, not handed out, so a write sent while
 * the socket is down still carries it.
 */
export const CLIENT_ID: string = randomUuid();
