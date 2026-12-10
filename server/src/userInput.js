const limits = {
  firstName: 80,
  lastName: 80,
  streetAddress: 120,
  city: 80,
  state: 40,
  phone: 40,
}

function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim()) return `${label} is required`
  if (value.trim().length > max) return `${label} must be ${max} characters or fewer`
  return null
}

export function parseUserBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a user object' }
  }

  const firstNameError = requiredText(body.firstName, 'First name', limits.firstName)
  if (firstNameError) return { error: firstNameError }
  const lastNameError = requiredText(body.lastName, 'Last name', limits.lastName)
  if (lastNameError) return { error: lastNameError }

  const address = body.address
  if (!address || typeof address !== 'object' || Array.isArray(address)) {
    return { error: 'Address is required' }
  }
  const streetError = requiredText(address.streetAddress, 'Street address', limits.streetAddress)
  if (streetError) return { error: streetError }
  const cityError = requiredText(address.city, 'City', limits.city)
  if (cityError) return { error: cityError }
  const stateError = requiredText(address.state, 'State', limits.state)
  if (stateError) return { error: stateError }

  const postal = address.postalCode
  if (typeof postal !== 'number' || !Number.isInteger(postal) || postal < 0 || postal > 2147483647) {
    return { error: 'Postal code must be a whole number' }
  }

  const photo = parsePhoto(body.photo)
  if (photo.error) return photo

  if (!Array.isArray(body.phoneNumbers)) return { error: 'Phone numbers must be a list' }
  if (body.phoneNumbers.length > 10) return { error: 'A user can have at most 10 phone numbers' }
  const phoneNumbers = []
  for (const phone of body.phoneNumbers) {
    const phoneError = requiredText(phone, 'Phone number', limits.phone)
    if (phoneError) return { error: phoneError }
    phoneNumbers.push(phone.trim())
  }

  return {
    value: {
      firstName: body.firstName.trim(),
      lastName: body.lastName.trim(),
      address: {
        streetAddress: address.streetAddress.trim(),
        city: address.city.trim(),
        state: address.state.trim(),
        postalCode: postal,
      },
      phoneNumbers,
      photo: photo.value,
    },
  }
}

function parsePhoto(photo) {
  if (photo == null) return { value: null }
  if (typeof photo !== 'object' || Array.isArray(photo)) return { error: 'Photo is invalid' }
  if (photo.status !== 'processing' && photo.status !== 'ready') {
    return { error: 'Photo status is invalid' }
  }
  if (photo.ext !== 'jpg' && photo.ext !== 'png' && photo.ext !== 'webp') {
    return { error: 'Photo type is invalid' }
  }
  return { value: { status: photo.status, ext: photo.ext } }
}
