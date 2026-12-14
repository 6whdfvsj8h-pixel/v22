import { useWorkspace } from './workshop/useWorkspace';
import { useInventorySync } from './workshop/useInventorySync';
import { usePersistence } from './workshop/usePersistence';
import { useConfirmationReview } from './workshop/useConfirmationReview';
import { useHardwareActions } from './workshop/useHardwareActions';
import { useAccountActions } from './workshop/useAccountActions';
import { useLocationActions } from './workshop/useLocationActions';
import { useSpoolActions } from './workshop/useSpoolActions';
import { useArchiveActions } from './workshop/useArchiveActions';
import { useCsvActions } from './workshop/useCsvActions';
import { useInstallation } from './workshop/useInstallation';
import { useConfirmedActions } from './workshop/useConfirmedActions';
import { useCatalogue } from './workshop/useCatalogue';
import { Navigation } from './workshop/Navigation';
import { WorkshopToolbar } from './workshop/WorkshopToolbar';
import { AnalyticsScreens } from './workshop/AnalyticsScreens';
import { InventoryScreen } from './workshop/InventoryScreen';
import { WorkshopScreens } from './workshop/WorkshopScreens';
import { EditorDialogs } from './workshop/EditorDialogs';
import { ConfirmationDialog } from './workshop/ConfirmationDialog';

export default function App() {
  const workspace = useWorkspace();
  useInventorySync(workspace);
  const persistence = usePersistence(workspace);
  const review = useConfirmationReview(workspace, persistence);
  const hardware = useHardwareActions(workspace, persistence, review);
  const account = useAccountActions(workspace);
  const locations = useLocationActions(workspace, persistence, review);
  const spools = useSpoolActions(workspace, persistence, review, hardware);
  const history = useArchiveActions(workspace, persistence, review);
  const csv = useCsvActions(workspace, persistence, review);
  const setup = useInstallation(workspace, persistence, review);
  const approval = useConfirmedActions(workspace, persistence, review, locations, history, csv);
  const catalogue = useCatalogue(workspace);

  return (
    <div className="min-h-screen flex flex-col bg-[#F8FAFC] text-slate-900">
      <Navigation
        workspace={workspace}
        catalogue={catalogue}
      />
      <main id="main-content" tabIndex={-1} className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        <WorkshopToolbar
          workspace={workspace}
          hardware={hardware}
          account={account}
          spools={spools}
          csv={csv}
          setup={setup}
        />
        <AnalyticsScreens
          workspace={workspace}
          persistence={persistence}
          review={review}
          spools={spools}
          catalogue={catalogue}
        />
        <InventoryScreen
          workspace={workspace}
          spools={spools}
          history={history}
          catalogue={catalogue}
        />
        <WorkshopScreens
          workspace={workspace}
          persistence={persistence}
          hardware={hardware}
          account={account}
          locations={locations}
          history={history}
          csv={csv}
          catalogue={catalogue}
        />
      </main>
      <EditorDialogs
        workspace={workspace}
        persistence={persistence}
        account={account}
        spools={spools}
        history={history}
      />
      <ConfirmationDialog
        workspace={workspace}
        review={review}
        setup={setup}
        approval={approval}
      />
    </div>
  );
}
