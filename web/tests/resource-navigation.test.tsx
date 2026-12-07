import {describe,expect,it,vi} from "vitest";
import {isWorkspaceResource,legacyWorkspaceHref,recordFieldsHref,workspaceResources} from "../src/lib/resource-navigation";
import Page from "../src/app/manage/[resource]/page";

vi.mock("next/navigation",()=>({redirect:(destination:string)=>{throw new Error(`redirect:${destination}`);}}));
describe("consolidated workspace route compatibility",()=>{
 it.each(workspaceResources)("preserves bookmarked list/editor state for %s",async resource=>{
  const searchParams={key:"19",q:"engine & oil",sort:"status",direction:"desc",page:"3",pageSize:"25"};
  const destination=legacyWorkspaceHref(resource,searchParams)!;
  const url=new URL(destination,"https://example.test");
  expect(url.pathname).toBe(`/${resource}`);
  expect(Object.fromEntries(url.searchParams)).toEqual({...searchParams,view:"records"});
  await expect(Page({params:Promise.resolve({resource}),searchParams:Promise.resolve(searchParams)})).rejects.toThrow(`redirect:${destination}`);
  expect(recordFieldsHref(resource,"new")).toBe(`/${resource}?view=records&key=new`);
 });
 it("preserves duplicate parameters for the backend to validate and prevents changing the legacy view",()=>{
  const url=new URL(legacyWorkspaceHref("repairs",{q:["one","two"],view:"work",key:"9"})!,"https://example.test");
  expect(url.searchParams.getAll("q")).toEqual(["one","two"]);
  expect(url.searchParams.get("view")).toBe("records");
 });
 it("redirects legacy estimates to its primary page with editor and list state intact",async()=>{
  const searchParams={key:"19",q:"brakes",sort:"estimateDate",direction:"desc",page:"3",pageSize:"25"};
  const destination=legacyWorkspaceHref("estimates",searchParams)!;
  expect(new URL(destination,"https://example.test").pathname).toBe("/estimates");
  expect(Object.fromEntries(new URL(destination,"https://example.test").searchParams)).toEqual(searchParams);
  await expect(Page({params:Promise.resolve({resource:"estimates"}),searchParams:Promise.resolve(searchParams)})).rejects.toThrow(`redirect:${destination}`);
  expect(legacyWorkspaceHref("estimates",{})).toBe("/estimates");
  expect(recordFieldsHref("estimates","new")).toBe("/estimates?key=new");
 });
 it.each(["customers","vehicles","technicians","estimate-lines","invoice-lines","parts-usage","service-history","workload","accounts"])("retains the unique %s route",async resource=>{
  expect(isWorkspaceResource(resource)).toBe(false);
  expect(legacyWorkspaceHref(resource,{})).toBeNull();
  expect(recordFieldsHref(resource)).toBe(`/manage/${resource}`);
  expect(await Page({params:Promise.resolve({resource}),searchParams:Promise.resolve({})})).toBeTruthy();
 });
});
