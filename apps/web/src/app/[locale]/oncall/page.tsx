'use client';

/** On call: who is on duty when, what they were called out for, and the rest before a shift. */
import { useOptionalSessionContext } from '../../../components/AppWorkspace';
import { OnCall } from './oncall-screen';

export default function OnCallPage() {
  const profile = useOptionalSessionContext()?.profile;
  // What is offered depends on the role, so nothing is loaded before it is known.
  return profile ? <OnCall key={profile.id} profile={profile} /> : null;
}
