import assert from "assert"
import * as Y from "yjs"

const relayUpdate = (
	update: Uint8Array,
	targets: Y.Doc[],
) => {
	for (const target of targets) Y.applyUpdate(target, update)
}

const base = new Y.Doc()
const baseText = base.getText("content")
baseText.insert(0, "hello")
const initial = Y.encodeStateAsUpdate(base)

const clients = [new Y.Doc(), new Y.Doc(), new Y.Doc()]
for (const client of clients) Y.applyUpdate(client, initial)

const updateA = (() => {
	const before = Y.encodeStateVector(clients[0])
	const text = clients[0].getText("content")
	text.insert(5, " A")
	return Y.encodeStateAsUpdate(clients[0], before)
})()

const updateB = (() => {
	const before = Y.encodeStateVector(clients[1])
	const text = clients[1].getText("content")
	text.insert(0, "B ")
	return Y.encodeStateAsUpdate(clients[1], before)
})()

const updateC = (() => {
	const before = Y.encodeStateVector(clients[2])
	const text = clients[2].getText("content")
	text.delete(1, 4)
	return Y.encodeStateAsUpdate(clients[2], before)
})()

for (const client of clients) {
	relayUpdate(updateA, [client])
	relayUpdate(updateB, [client])
	relayUpdate(updateC, [client])
}

const values = clients.map((client) => client.getText("content").toString())
assert(values.every((value) => value === values[0]), "three clients did not converge")

const secondFile = new Y.Doc()
const secondText = secondFile.getText("content")
secondText.insert(0, "isolated")
assert(clients[0].getText("content").toString() !== secondText.toString())
assert.strictEqual(secondText.toString(), "isolated")

console.log(`Yjs convergence test passed: ${values[0]}`)
