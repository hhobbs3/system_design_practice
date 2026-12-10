import { useState } from 'react'

const empty = {
  firstName: '',
  lastName: '',
  streetAddress: '',
  city: '',
  state: '',
  postalCode: '',
  phones: '',
}

function fromUser(user) {
  if (!user) return empty
  return {
    firstName: user.firstName,
    lastName: user.lastName,
    streetAddress: user.address.streetAddress,
    city: user.address.city,
    state: user.address.state,
    postalCode: String(user.address.postalCode),
    phones: user.phoneNumbers.join('\n'),
  }
}

export default function UserForm({ user, submitLabel, onSubmit, onCancel, onDelete }) {
  const [fields, setFields] = useState(() => fromUser(user))
  const [error, setError] = useState(null)
  const [pending, setPending] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  function setField(name, value) {
    setFields((current) => ({ ...current, [name]: value }))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (!/^\d+$/.test(fields.postalCode)) {
      setError('Postal code must be a whole number')
      return
    }
    setPending(true)
    setError(null)
    try {
      await onSubmit({
        firstName: fields.firstName,
        lastName: fields.lastName,
        address: {
          streetAddress: fields.streetAddress,
          city: fields.city,
          state: fields.state,
          postalCode: Number(fields.postalCode),
        },
        phoneNumbers: fields.phones.split('\n').map((phone) => phone.trim()).filter(Boolean),
      })
    } catch (err) {
      setError(err.message)
      setPending(false)
    }
  }

  async function handleDelete() {
    if (!confirmingDelete) {
      setConfirmingDelete(true)
      return
    }
    setPending(true)
    setError(null)
    try {
      await onDelete()
    } catch (err) {
      setError(err.message)
      setPending(false)
      setConfirmingDelete(false)
    }
  }

  return (
    <form className="form" onSubmit={handleSubmit}>
      <div className="row-2">
        <label>
          First name
          <input
            value={fields.firstName}
            onChange={(event) => setField('firstName', event.target.value)}
            autoComplete="given-name"
            required
          />
        </label>
        <label>
          Last name
          <input
            value={fields.lastName}
            onChange={(event) => setField('lastName', event.target.value)}
            autoComplete="family-name"
            required
          />
        </label>
      </div>
      <label>
        Street
        <input
          value={fields.streetAddress}
          onChange={(event) => setField('streetAddress', event.target.value)}
          autoComplete="street-address"
          required
        />
      </label>
      <div className="row-3">
        <label>
          City
          <input
            value={fields.city}
            onChange={(event) => setField('city', event.target.value)}
            autoComplete="address-level2"
            required
          />
        </label>
        <label>
          State
          <input
            value={fields.state}
            onChange={(event) => setField('state', event.target.value)}
            autoComplete="address-level1"
            required
          />
        </label>
        <label>
          Postal code
          <input
            value={fields.postalCode}
            onChange={(event) => setField('postalCode', event.target.value)}
            inputMode="numeric"
            autoComplete="postal-code"
            required
          />
        </label>
      </div>
      <label>
        Phones
        <textarea
          value={fields.phones}
          onChange={(event) => setField('phones', event.target.value)}
          rows={3}
          placeholder="One number per line"
        />
      </label>
      {error && <p className="status" role="alert">{error}</p>}
      <div className="actions">
        <button type="submit" disabled={pending}>{submitLabel}</button>
        {onCancel && (
          <button type="button" onClick={onCancel} disabled={pending}>Cancel</button>
        )}
        {onDelete && (
          <button type="button" className="danger" onClick={handleDelete} disabled={pending}>
            {confirmingDelete ? 'Confirm delete' : 'Delete user'}
          </button>
        )}
      </div>
    </form>
  )
}
