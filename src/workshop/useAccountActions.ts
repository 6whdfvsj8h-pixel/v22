import { signOut } from 'firebase/auth';
import { auth, signInWithGoogleSheets, clearCachedGoogleAccessToken } from '../firebase';
import type { WorkspaceModel } from './useWorkspace';

export function useAccountActions(workspace: WorkspaceModel) {
  const { setGoogleAccessToken, showBanner } = workspace;
  // Sign in / Sign out handlers
  const handleSignInGoogle = async () => {
    try {
      const { accessToken } = await signInWithGoogleSheets(false);
      setGoogleAccessToken(accessToken);
      showBanner(
        'Connected to Google Cloud Firestore & Google Sheets for live Mac Mini M4 & Windows Laptop sync.',
        { durationMs: 4000 }
      );
    } catch (err) {
      showBanner(
        err instanceof Error ? `Sign-in notice: ${err.message}` : 'Google sign-in was cancelled.',
        { durationMs: 4000 }
      );
    }
  };

  const handleConnectGoogleSheets = async (): Promise<string | null> => {
    const { accessToken } = await signInWithGoogleSheets(false);
    setGoogleAccessToken(accessToken);
    return accessToken;
  };

  const handleSignOut = async () => {
    clearCachedGoogleAccessToken();
    setGoogleAccessToken(null);
    await signOut(auth);
    showBanner('Signed out of cloud sync; operating in local workstation cache.');
  };

  return {
    handleSignInGoogle, handleConnectGoogleSheets, handleSignOut
  };
}

export type AccountActionsModel = ReturnType<typeof useAccountActions>;
