import { useEffect, useRef } from 'react'
import { AudioLines, Camera, Clapperboard, FileVideo, Gamepad2, Image, Mic, Monitor, Plug, Type, UserRound, X } from 'lucide-react'

export const sourceIcons = { screen: Monitor, game: Gamepad2, obs: Plug, camera: Camera, mic: Mic, image: Image, video: FileVideo, text: Type, guest: UserRound, slate: Clapperboard }

export function Mark() {
  return <div className="brand-mark" aria-hidden="true"><AudioLines size={21} strokeWidth={2.5} /></div>
}

export function Panel({ title, icon: Icon, action, children, className = '' }) {
  return <section className={'panel ' + className}>
    <div className="panel-head"><div className="panel-title">{Icon && <Icon size={16} />}<h2>{title}</h2></div>{action}</div>
    {children}
  </section>
}

export function IconButton({ icon: Icon, label, ...props }) {
  return <button type="button" className="icon-button" aria-label={label} title={label} {...props}><Icon size={16} /></button>
}

export function Modal({ title, onClose, children, wide = false }) {
  const dialog = useRef()
  useEffect(() => {
    const current = dialog.current
    current.showModal()
    return () => current.close()
  }, [])
  return <dialog ref={dialog} aria-label={title} className={wide ? 'modal wide' : 'modal'} onCancel={event => { event.preventDefault(); onClose() }}>
    <header><h2>{title}</h2><IconButton icon={X} label="Close" onClick={onClose}/></header>
    <div className="modal-inner">{children}</div>
  </dialog>
}

export function Field({ label, children }) {
  return <label className="field"><span>{label}</span>{children}</label>
}

export function Media({ stream, muted = false, controls = false, ...props }) {
  const ref = useRef()
  useEffect(() => {
    const video = ref.current
    video.srcObject = stream || null
    if (stream) video.play().catch(() => {})
    return () => { video.srcObject = null }
  }, [stream])
  return <video ref={ref} muted={muted} playsInline autoPlay controls={controls} {...props} />
}
