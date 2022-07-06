import React from 'react';
import type { AppProps } from 'next/app';
import '../styles/globals.css';

export default function HookRelayApp({
  Component,
  pageProps
}: AppProps): React.ReactElement {
  return <Component {...pageProps} />;
}
