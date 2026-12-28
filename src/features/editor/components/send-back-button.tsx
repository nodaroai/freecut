import { Check, Loader2, LogOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useSendBack } from '@/features/editor/deps/embedded-contract'

/** Save & Exit: hand the project back to the page the editor is embedded in. */
export function SendBackButton({ className = '' }: { className?: string }) {
  const { saveExit, isSaving, sendBackStatus, progress, renderer } = useSendBack()

  // A video Save & Exit reports its render's progress; the project JSON alone has none.
  const savingLabel = progress === null ? 'Saving...' : `Saving... ${Math.round(progress)}%`
  const label =
    sendBackStatus === 'sent'
      ? 'Saved!'
      : sendBackStatus === 'saving'
        ? savingLabel
        : sendBackStatus === 'error'
          ? 'Error'
          : 'Save & Exit'

  const icon =
    sendBackStatus === 'sent' ? (
      <Check className="h-4 w-4" />
    ) : isSaving ? (
      <Loader2 className="h-4 w-4 animate-spin" />
    ) : (
      <LogOut className="h-4 w-4" />
    )

  return (
    <>
      {renderer}
      <Button
        size="sm"
        className={`gap-1.5 glow-primary-sm ${className}`}
        onClick={saveExit}
        disabled={isSaving || sendBackStatus === 'sent'}
      >
        {icon}
        {label}
      </Button>
    </>
  )
}
