// Faux relais Nostr en mémoire : remplace tous les WebSocket des pages, pour
// tester sans Internet.
export const createFakeRelay = () => {
  const subscriptions = new Map() // socket → Map(id → filtre)

  const matches = (filter, event) =>
    filter.kinds.includes(event.kind) &&
    event.tags.some(([name, value]) => name === 'x' && filter['#x'].includes(value))

  return context =>
    context.routeWebSocket(/^wss:/, socket => {
      const mine = new Map()
      subscriptions.set(socket, mine)
      socket.onClose(() => subscriptions.delete(socket))
      socket.onMessage(raw => {
        const [type, ...args] = JSON.parse(raw)
        if (type === 'REQ') {
          mine.set(args[0], args[1])
          socket.send(JSON.stringify(['EOSE', args[0]]))
        } else if (type === 'CLOSE') {
          mine.delete(args[0])
        } else if (type === 'EVENT') {
          const [event] = args
          socket.send(JSON.stringify(['OK', event.id, true, '']))
          for (const [other, filters] of subscriptions) {
            if (other.url() !== socket.url()) continue
            for (const [id, filter] of filters) {
              if (matches(filter, event)) other.send(JSON.stringify(['EVENT', id, event]))
            }
          }
        }
      })
    })
}
