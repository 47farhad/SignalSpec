import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ProjectsShell } from '@/components/projects/ProjectsShell';

export const metadata: Metadata = {
  title: 'Projects',
};

export default function ProjectsLayout({ children }: { children: ReactNode }) {
  return <ProjectsShell>{children}</ProjectsShell>;
}
