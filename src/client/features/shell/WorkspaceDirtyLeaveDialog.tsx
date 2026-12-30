import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export interface WorkspaceDirtyLeaveDialogProps {
  open: boolean;
  title: string;
  description: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function WorkspaceDirtyLeaveDialog({
  open,
  title,
  description,
  onCancel,
  onConfirm,
}: WorkspaceDirtyLeaveDialogProps) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
    >
      <AlertDialogContent data-testid="workspace-dirty-leave-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="workspace-dirty-leave-cancel">
            继续编辑
          </AlertDialogCancel>
          <AlertDialogAction
            data-testid="workspace-dirty-leave-confirm"
            onClick={onConfirm}
          >
            确认离开
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default WorkspaceDirtyLeaveDialog;
