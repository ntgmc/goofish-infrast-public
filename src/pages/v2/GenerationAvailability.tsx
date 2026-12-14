import { copy } from '../../copy'
import { useServiceStatus } from '../../hooks/useServiceStatus'

export default function GenerationAvailability() {
  const { status, error, optimizationStatus, updatedAt } = useServiceStatus()
  const text = copy.v2.generationPage
  if (error) return <p className="v2-feedback" role="status">{text.statusUnknown}</p>
  if (!status || optimizationStatus !== 'unavailable') return null
  return <p className="v2-feedback" role="status">{text.serviceUnavailable(updatedAt)}</p>
}
