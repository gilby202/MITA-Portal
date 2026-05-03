import * as React from "react"
import * as TabsPrimitive from "@radix-ui/react-tabs"

import { cn } from "@/lib/utils"

const Tabs = TabsPrimitive.Root

// Click-and-drag horizontal scrolling for the tab strip. The strip already has
// overflow-x-auto so touch devices can swipe; this hook adds mouse-drag support
// so that on small desktop windows users can grab the strip and pull hidden
// tabs into view. We swallow the click that follows a drag (>5px) so dragging
// past a tab doesn't accidentally activate it.
function useDragScroll<T extends HTMLElement>() {
  const ref = React.useRef<T | null>(null)
  React.useEffect(() => {
    const el = ref.current
    if (!el) return
    let isDown = false
    let dragged = false
    let startX = 0
    let startScroll = 0

    const onPointerDown = (e: PointerEvent) => {
      // Only react to primary mouse button; let touch/pen use native scrolling.
      if (e.pointerType !== "mouse" || e.button !== 0) return
      isDown = true
      dragged = false
      startX = e.clientX
      startScroll = el.scrollLeft
      el.classList.add("cursor-grabbing")
    }
    const onPointerMove = (e: PointerEvent) => {
      if (!isDown) return
      const dx = e.clientX - startX
      if (Math.abs(dx) > 5) dragged = true
      el.scrollLeft = startScroll - dx
    }
    const stop = () => {
      isDown = false
      el.classList.remove("cursor-grabbing")
    }
    const onClickCapture = (e: MouseEvent) => {
      if (dragged) {
        e.stopPropagation()
        e.preventDefault()
        dragged = false
      }
    }

    el.addEventListener("pointerdown", onPointerDown)
    window.addEventListener("pointermove", onPointerMove)
    window.addEventListener("pointerup", stop)
    window.addEventListener("pointercancel", stop)
    el.addEventListener("click", onClickCapture, true)
    return () => {
      el.removeEventListener("pointerdown", onPointerDown)
      window.removeEventListener("pointermove", onPointerMove)
      window.removeEventListener("pointerup", stop)
      window.removeEventListener("pointercancel", stop)
      el.removeEventListener("click", onClickCapture, true)
    }
  }, [])
  return ref
}

const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, ...props }, ref) => {
  const dragRef = useDragScroll<HTMLDivElement>()
  // Merge the forwarded ref with our internal drag ref.
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      dragRef.current = node
      if (typeof ref === "function") ref(node)
      else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = node
    },
    [ref, dragRef],
  )
  return (
    <TabsPrimitive.List
      ref={setRefs}
      className={cn(
        // `flex w-full min-w-0 justify-start` (instead of inline-flex / max-w-full)
        // pins the strip to its slot's width so it can never bleed past the
        // sidebar; combined with overflow-x-auto + the drag handler, hidden
        // tabs are reachable by scroll/drag instead of being clipped.
        "flex w-full min-w-0 h-9 items-center justify-start rounded-lg bg-muted p-1 text-muted-foreground overflow-x-auto overflow-y-hidden whitespace-nowrap cursor-grab select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className
      )}
      {...props}
    />
  )
})
TabsList.displayName = TabsPrimitive.List.displayName

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      "inline-flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium ring-offset-background transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow",
      className
    )}
    {...props}
  />
))
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      "mt-2 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      className
    )}
    {...props}
  />
))
TabsContent.displayName = TabsPrimitive.Content.displayName

export { Tabs, TabsList, TabsTrigger, TabsContent }
