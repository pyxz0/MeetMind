/** A connection failure is not proof that the saved account has expired. */
export async function verifySession<T>(load: () => Promise<T>, resetSpace: () => void): Promise<
  { state: 'ready'; user: T } | { state: 'expired' | 'retry' }
> {
  try {
    const user = await load().catch(error => {
      if (error?.response?.data?.code !== 'TENANT_ACCESS_REVOKED') throw error
      resetSpace()
      return load()
    })
    return { state: 'ready', user }
  } catch (error: any) {
    return { state: error?.response?.status === 401 ? 'expired' : 'retry' }
  }
}
