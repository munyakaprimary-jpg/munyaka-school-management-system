import React from 'react';
import { Button } from "@/components/ui/button";
import { deleteEntity } from '@/services/cascadeDelete';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  authPassword?: string;
  setAuthPassword?: (value: string) => void;
  authError?: string;
  setAuthError?: (value: string) => void;
  isVerifying?: boolean;
  setIsVerifying?: (value: boolean) => void;
  learnerToDelete: { id: string; name: string } | null;
  onVerify: () => void;
}

const AuthModal: React.FC<AuthModalProps> = ({
  isOpen,
  onClose,
  learnerToDelete,
  onVerify
}) => {
  if (!isOpen) return null;

  const handleConfirm = async () => {
    try {
      if (learnerToDelete?.id) {
        const learnerId = String(learnerToDelete.id);
        // Unified cascading delete: tombstones every alias, scrubs all
        // learner mirrors + roll_call/marks/fees dependents, queues the
        // 4-segment Firestore delete
        // (`schools/munyaka-primary-js/learners/<canonicalId>`), cleans
        // hashes, and fires reactive events for instant cross-screen updates.
        await deleteEntity('learners', learnerId, {
          record: { id: learnerId, name: learnerToDelete.name },
          includeTopLevel: true,
        });

        window.dispatchEvent(new Event('learners_updated'));
        window.dispatchEvent(new Event('storage'));
      }
      onVerify();
      onClose();
    } catch (error) {
      console.error("[DeleteLearner] Delete failed:", error);
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm animate-in fade-in">
      <div className="w-full max-w-md bg-white rounded-3xl p-6 sm:p-8 shadow-2xl border border-slate-100">
        <h3 className="text-xl font-black text-slate-900 tracking-tight">Confirm Deletion</h3>
        <p className="mt-2 text-sm text-slate-600 font-medium leading-relaxed">
          Are you sure you want to delete <strong className="text-slate-900">{learnerToDelete?.name || 'this learner'}</strong>? 
          This action will permanently remove the record from local storage and Firestore.
        </p>

        <div className="mt-8 flex justify-end gap-3">
          <Button 
            type="button" 
            variant="ghost"
            onClick={onClose}
            className="rounded-xl font-bold text-slate-600 hover:bg-slate-100"
          >
            Cancel
          </Button>
          <Button 
            type="button" 
            onClick={handleConfirm}
            className="rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold px-6 shadow-lg shadow-red-200"
          >
            Confirm Delete
          </Button>
        </div>
      </div>
    </div>
  );
};

export default AuthModal;
