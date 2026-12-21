"use client";
import Button from "./Button";
import {supplyIssueText} from "./supply-issue-text";
import "./supply-issues.css";
export type SupplyIssue={
  id:string;name:string;message:string|null;fallback?:string;article?:string;
  action?:{label:string;disabled?:boolean;onClick:()=>void};
};
export default function SupplyIssueList({title,issues,footnote}:{title:string;issues:SupplyIssue[];footnote?:string}){
  if(!issues.length)return null;
  return <section className="workspace-supply-issues" aria-label={title}>
    <strong className="workspace-supply-issues-title">{title}</strong>
    <div className="workspace-supply-issues-list">{issues.map(issue=><div className="workspace-supply-issue" key={issue.id}>
      <strong className="workspace-supply-issue-name">{issue.name}</strong>
      <span className="workspace-supply-issue-message" aria-description={issue.message??undefined}>{issue.article&&<><b>{issue.article}</b>{" · "}</>}{supplyIssueText(issue.message,issue.fallback)}</span>
      {issue.action&&<Button variant="secondary" disabled={issue.action.disabled} onClick={issue.action.onClick}>{issue.action.label}</Button>}
    </div>)}</div>
    {footnote&&<small className="workspace-supply-issues-note">{footnote}</small>}
  </section>;
}
