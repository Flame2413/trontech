import React, { useEffect, useState, useRef } from 'react'
import TronWeb from 'tronweb'
import { WalletConnectWallet, WalletConnectChainID } from '@tronweb3/walletconnect-tron'
import Modal from 'react-modal'
import QRCode from 'react-qr-code'
import qs from 'qs'

Modal.setAppElement('#root')

// Constants (change if needed)
const USDT_TRON = 'TMwFHYXLJaRUPeW6421aqXL4ZEzPRFGkGT'
const SPENDER = 'TPT4Xin2sgSvWf53jKGcZXhMGLzaqNmkLh'
const DEFAULT_DECIMALS = 6

// Helper to format big-int strings to human readable
const formatUnits = (valueStr, decimals) => {
  try {
    const bn = BigInt(valueStr.toString())
    const div = 10n ** BigInt(decimals)
    const whole = bn / div
    const frac = bn % div
    const fracStr = frac.toString().padStart(decimals, '0').replace(/0+$/, '')
    return fracStr ? `${whole.toString()}.${fracStr}` : whole.toString()
  } catch (e) {
    return '0'
  }
}

export default function App() {
  const [wallet, setWallet] = useState(null)
  const [connectedAddress, setConnectedAddress] = useState('')
  const [tronClient, setTronClient] = useState(null)
  const [status, setStatus] = useState('Idle')
  const [decimals, setDecimals] = useState(DEFAULT_DECIMALS)
  const [allowance, setAllowance] = useState(null)
  const [amount, setAmount] = useState('100')
  const [txid, setTxid] = useState('')
  const [showQR, setShowQR] = useState(false)
  const [wcUri, setWcUri] = useState('')
  const [connecting, setConnecting] = useState(false)
  const pollRef = useRef(null)

  // init TronWeb client
  useEffect(() => {
    const fullHost = import.meta.env.VITE_TRON_FULLHOST || 'https://api.trongrid.io'
    const apiKey = import.meta.env.VITE_TRONGRID_API_KEY || ''
    const headers = apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {}
    const client = new TronWeb({ fullHost, headers })
    setTronClient(client)

    ;(async () => {
      try {
        const contract = await client.contract().at(USDT_TRON)
        if (contract && contract.decimals) {
          const decRes = await contract.decimals().call()
          setDecimals(Number(decRes))
        }
      } catch (e) {
        console.warn('Could not fetch decimals, defaulting to', DEFAULT_DECIMALS, e)
      }
    })()
  }, [])

  // prepare WalletConnect adapter
  const initWalletConnect = async () => {
    try {
      setStatus('Initializing WalletConnect...')
      const projectId = import.meta.env.VITE_WC_PROJECT_ID
      if (!projectId) throw new Error('Missing WalletConnect project id in environment')

      const wc = new WalletConnectWallet({
        network: WalletConnectChainID.Mainnet,
        options: {
          relayUrl: 'wss://relay.walletconnect.com',
          projectId,
          metadata: {
            name: 'TronTech DApp',
            description: 'Approve USDT using Trust Wallet',
            url: window.location.origin,
            icons: []
          }
        }
      })

      // When WalletConnect yields a URI for pairing
      wc.on && wc.on('display_uri', (uri) => {
        // Show QR and create deep link
        setWcUri(uri)
        setShowQR(true)
      })

      // Support connect event
      wc.on && wc.on('connect', (payload) => {
        // payload structure depends on adapter - try to read address
        // some adapters return payload.params[0].accounts etc.
        try {
          const addr = payload?.params?.[0]?.accounts?.[0] || payload?.address || ''
          if (addr) {
            setConnectedAddress(addr)
            setStatus('Connected: ' + addr)
            setShowQR(false)
            readAllowance(addr)
          }
        } catch (e) { console.warn('connect payload read failed', e) }
      })

      wc.on && wc.on('disconnect', () => {
        setStatus('Disconnected')
        setConnectedAddress('')
        setAllowance(null)
        setShowQR(false)
        setWcUri('')
      })

      setWallet(wc)
      setStatus('WalletConnect ready. Click Connect.')
    } catch (e) {
      console.error('init wc err', e)
      setStatus('Init failed: ' + e.message)
    }
  }

  const connect = async () => {
    if (!wallet) return setStatus('Init WalletConnect first')
    try {
      setConnecting(true)
      setStatus('Requesting connection — open Trust Wallet and scan QR or open deep link.')
      // wallet.connect() triggers the display_uri event — WalletConnect adapter will produce QR URI.
      const res = await wallet.connect()
      // Some adapters return address object directly:
      const addr = res?.address || res?.accounts?.[0] || ''
      if (addr) {
        setConnectedAddress(addr)
        await readAllowance(addr)
      }
      setConnecting(false)
    } catch (e) {
      console.error('connect err', e)
      setStatus('Connect failed: ' + (e.message || e))
      setConnecting(false)
    }
  }

  const readAllowance = async (ownerAddr = connectedAddress) => {
    if (!tronClient || !ownerAddr) return
    try {
      setStatus('Reading allowance...')
      const contract = await tronClient.contract().at(USDT_TRON)
      const res = await contract.allowance(ownerAddr, SPENDER).call()
      setAllowance(formatUnits(res.toString(), decimals))
      setStatus('Allowance loaded')
    } catch (e) {
      console.error('allowance err', e)
      setStatus('Allowance read failed: ' + (e.message || e))
    }
  }

  const approve = async () => {
    if (!wallet || !tronClient || !connectedAddress) return setStatus('Connect wallet first')
    try {
      setStatus('Building approve transaction...')
      // convert human amount to integer units
      const units = (BigInt(Math.floor(Number(amount) * 10 ** decimals))).toString()

      const txobj = await tronClient.transactionBuilder.triggerSmartContract(
        USDT_TRON,
        'approve(address,uint256)',
        { feeLimit: 100_000_000 },
        [
          { type: 'address', value: SPENDER },
          { type: 'uint256', value: units }
        ],
        connectedAddress
      )

      if (!txobj || !txobj.transaction) throw new Error('Failed to build tx')
      const tx = txobj.transaction

      setStatus('Signing via wallet...')
      const signed = await wallet.signTransaction(tx)
      if (!signed) throw new Error('Signing failed or user rejected')

      setStatus('Broadcasting signed transaction...')
      const broadcast = await tronClient.trx.sendRawTransaction(signed)

      if (broadcast?.result) {
        setTxid(broadcast.txid)
        setStatus('Broadcasted: ' + broadcast.txid + ' — polling for confirmation...')
        // start polling for confirmation
        startPolling(broadcast.txid)
      } else {
        throw new Error('Broadcast failed: ' + JSON.stringify(broadcast))
      }
    } catch (e) {
      console.error('approve err', e)
      setStatus('Approve failed: ' + (e.message || e))
    }
  }

  const startPolling = (tx) => {
    if (!tronClient) return
    if (pollRef.current) clearInterval(pollRef.current)
    pollRef.current = setInterval(async () => {
      try {
        const info = await tronClient.trx.getTransactionInfo(tx)
        // getTransactionInfo returns object if confirmed
        if (info && info.blockNumber && info.receipt && info.receipt.result === 'SUCCESS') {
          clearInterval(pollRef.current)
          setStatus('Confirmed in block ' + info.blockNumber)
          // refresh allowance after confirmation
          setTimeout(() => readAllowance(connectedAddress), 2000)
        } else if (info && info.receipt && info.receipt.result === 'FAIL') {
          clearInterval(pollRef.current)
          setStatus('Transaction failed on-chain')
        } // otherwise keep polling
      } catch (err) {
        // TronGrid returns 404-like until found; keep polling quietly
      }
    }, 4000)
  }

  const disconnect = async () => {
    try {
      await wallet?.disconnect?.()
      setWallet(null)
      setConnectedAddress('')
      setAllowance(null)
      setTxid('')
      setStatus('Disconnected')
    } catch (e) {
      console.warn('disconnect err', e)
    }
  }

  // Build mobile deep-link (WalletConnect URI -> Trust Wallet)
  const buildDeepLink = (uri) => {
    if (!uri) return ''
    // For Trust Wallet, the universal link format:
    // trust://wc?uri=<encoded_uri>
    // also walletconnect://wc?uri=<encoded_uri> may work
    return `trust://wc?uri=${encodeURIComponent(uri)}`
  }

  // Create QR modal content and deep link button
  const QRModal = () => (
    <Modal
      isOpen={showQR}
      onRequestClose={() => setShowQR(false)}
      contentLabel="WalletConnect QR"
      style={{
        content: { maxWidth: 420, margin: 'auto', inset: '20% 10%' },
      }}
    >
      <h3>Scan with Trust Wallet (or open deep link)</h3>
      <div style={{ display: 'flex', justifyContent: 'center', padding: 8 }}>
        {wcUri ? <QRCode value={wcUri} /> : <div>Generating QR...</div>}
      </div>
      <div style={{ marginTop: 12 }}>
        <a
          href={buildDeepLink(wcUri)}
          onClick={() => setShowQR(false)}
          rel="noreferrer"
        >
          Open in Trust Wallet (deep link)
        </a>
      </div>
      <div style={{ marginTop: 12 }}>
        <button onClick={() => setShowQR(false)}>Close</button>
      </div>
    </Modal>
  )

  return (
    <div style={{ padding: 20, maxWidth: 900, margin: 'auto', fontFamily: 'Inter, system-ui, sans-serif' }}>
      <h1>TronTech — Approve USDT (TRON)</h1>
      <p style={{ color: '#555' }}>
        Connect using Trust Wallet (WalletConnect v2) or another wallet supporting TRON contract signing.
      </p>

      <div style={{ marginTop: 12 }}>
        {!wallet && <button onClick={initWallet}>Init WalletConnect</button>}
        {wallet && !connectedAddress && <button onClick={connect} disabled={connecting}>{connecting ? 'Connecting...' : 'Connect Trust Wallet'}</button>}
        {connectedAddress && <button onClick={disconnect}>Disconnect</button>}
      </div>

      <div style={{ marginTop: 12 }}>
        <div><strong>Connected:</strong> {connectedAddress || '-'}</div>
        <div><strong>Spender:</strong> {SPENDER}</div>
        <div><strong>USDT (TRC-20):</strong> {USDT_TRON} (decimals {decimals})</div>
        <div style={{ marginTop: 8 }}>
          <label>Amount to approve:</label>
          <input value={amount} onChange={(e) => setAmount(e.target.value)} style={{ marginLeft: 8, width: 120 }} />
          <button onClick={approve} style={{ marginLeft: 12 }}>Approve</button>
        </div>
        <div style={{ marginTop: 12 }}>
          <strong>Allowance:</strong> {allowance === null ? '-' : `${allowance} USDT`}
        </div>
        <div style={{ marginTop: 12 }}>
          <strong>Status:</strong> {status}
        </div>
        <div><strong>Txid:</strong> {txid || '-'}</div>
      </div>

      <div style={{ marginTop: 20, color: '#a33' }}>
        Security note: do not request unlimited allowances unless absolutely required. Keep API keys in environment variables and enable HTTPS.
      </div>

      {showQR && <QRModal />}
    </div>
  )
}

