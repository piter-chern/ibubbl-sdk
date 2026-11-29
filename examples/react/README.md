# react example

The full Vite example is built in a later phase (plan §7). Whatever it grows into, it
mounts `<DialerProvider>` once, at the app root, above the router:

```tsx
createRoot(document.getElementById('root')!).render(
  <DialerProvider options={{ tokenProvider }}>
    <RouterProvider router={router} />
  </DialerProvider>,
)
```

Unmounting the provider while a call rings ends that ring for every rep and the
dashboard (see `packages/dialer-react/README.md`).
